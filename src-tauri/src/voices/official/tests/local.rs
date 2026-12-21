//! Local file selection must prove the same package as the public download.
use super::super::VerifiedPackages;
use super::{VoiceState, download, pin, release_fixture};
use std::{fs, path::Path};
use talechime::{
    ImportAction, ImportDecision, ImportPreview, ImportReport, ImportStatus, TransferControl,
};

fn submit(
    state: &VoiceState,
    preview: ImportPreview,
    action: ImportAction,
    control: &TransferControl,
) -> ImportReport {
    let plan = state
        .library
        .plan_import(preview, vec![ImportDecision { entry: 0, action }])
        .unwrap();
    state.library.import_selected(plan, control)
}

fn check(
    state: &VoiceState,
    base: &Path,
    catalog: &super::super::Snapshot,
    path: &Path,
) -> (ImportPreview, VerifiedPackages) {
    let paths = [path.to_owned()];
    let control = TransferControl::default();
    let preview = state
        .library
        .inspect_import(&paths, Default::default(), &control)
        .unwrap();
    let packages = VerifiedPackages::check(catalog, base, &preview, &paths, &control).unwrap();
    (preview, packages)
}

#[test]
fn renamed_release_uses_checked_bytes_and_reconciles_offline_after_restart() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path();
    let (file, manifest, _) = release_fixture(base);
    let release = pin(manifest);
    let catalog = release.load().unwrap();
    let renamed = base.join("01-我的文件.voice");
    fs::rename(file, &renamed).unwrap();
    let state = VoiceState::new(base.join("library")).unwrap();
    let (preview, packages) = check(&state, base, &catalog, &renamed);
    let view = crate::voices::library::preview(1, &preview, &packages);
    assert_eq!(
        view.entries[0].official_terms.as_ref().unwrap().attribution,
        "test"
    );
    let package = &catalog.voices[0].files.package;
    let cached = download::artifact(base, package).unwrap();
    assert!(!cached.exists());
    fs::write(&renamed, b"replaced after review").unwrap();
    let mut report = submit(&state, preview, ImportAction::Import, &Default::default());
    packages.publish(&mut report);
    assert_eq!(report.items[0].status, ImportStatus::Imported);
    assert!(package.matches(&fs::read(&cached).unwrap()));
    drop(state);
    let state = VoiceState::new(base.join("library")).unwrap();
    assert!(catalog.project(&state, base).unwrap().voices[0].installed);
    // An inconsistent second entry must not strip the first voice of its provenance.
    let mixed = || {
        let mut snapshot = release.load().unwrap();
        let mut broken = release.load().unwrap().voices.remove(0);
        broken.id = "broken".into();
        broken.fingerprint = "0".repeat(64);
        snapshot.voices.push(broken);
        snapshot
    };
    assert!(mixed().project(&state, base).is_err());
    let installed = mixed().installed_official(&state, base);
    assert!(installed.by_local_id.contains_key("fixture"));
    let roles = mixed().roles(&state, base).unwrap();
    assert_eq!(roles.len(), 1);
    assert_eq!(roles[0].id(), "fixture");
}

#[test]
fn identical_metadata_or_a_matching_filename_alone_cannot_grant_official_status() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path();
    let (file, mut manifest, _) = release_fixture(base);
    let release = pin(manifest.clone());
    let state = VoiceState::new(base.join("library")).unwrap();
    manifest["voices"][0]["files"]["package"]["sha256"] = super::digest(b"another archive").into();
    let catalog = pin(manifest).load().unwrap();
    let (preview, packages) = check(&state, base, &catalog, &file);
    assert!(packages.terms(0).is_none());
    let mut report = submit(&state, preview, ImportAction::Import, &Default::default());
    packages.publish(&mut report);
    assert_eq!(report.items[0].status, ImportStatus::Imported);
    assert!(catalog.roles(&state, base).unwrap().is_empty());
    // Explicitly selecting the original bytes under the right snapshot repairs
    // a previous local import without overwriting a user's edited description.
    state.library.describe("fixture", Some("个人备注")).unwrap();
    let catalog = release.load().unwrap();
    let (preview, packages) = check(&state, base, &catalog, &file);
    let mut report = submit(&state, preview, ImportAction::Import, &Default::default());
    packages.publish(&mut report);
    assert_eq!(report.items[0].status, ImportStatus::AlreadyPresent);
    assert_eq!(
        state.library.get("fixture").unwrap().description(),
        Some("个人备注")
    );
    assert_eq!(catalog.roles(&state, base).unwrap().len(), 1);
}

#[test]
fn discarded_skipped_and_cancelled_imports_drop_their_pending_files() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path();
    let (path, manifest, _) = release_fixture(base);
    let catalog = pin(manifest).load().unwrap();
    let state = VoiceState::new(base.join("library")).unwrap();
    let cached = download::artifact(base, &catalog.voices[0].files.package).unwrap();
    let empty = || assert_eq!(fs::read_dir(cached.parent().unwrap()).unwrap().count(), 0);
    drop(check(&state, base, &catalog, &path));
    empty();
    for (action, expected) in [
        (ImportAction::Skip, ImportStatus::Skipped),
        (ImportAction::Import, ImportStatus::Cancelled),
    ] {
        let (preview, packages) = check(&state, base, &catalog, &path);
        let control = TransferControl::default();
        if expected == ImportStatus::Cancelled {
            control.cancel();
        }
        let mut report = submit(&state, preview, action, &control);
        packages.publish(&mut report);
        assert_eq!(report.items[0].status, expected);
        empty();
    }
    assert!(state.library.inventory().unwrap().assets.is_empty());
}

#[test]
fn failed_cache_publication_keeps_the_voice_and_a_retry_can_repair_it() {
    let root = tempfile::tempdir().unwrap();
    let base = root.path();
    let (path, manifest, _) = release_fixture(base);
    let catalog = pin(manifest).load().unwrap();
    let state = VoiceState::new(base.join("library")).unwrap();
    let cached = download::artifact(base, &catalog.voices[0].files.package).unwrap();
    let (preview, packages) = check(&state, base, &catalog, &path);
    fs::create_dir(&cached).unwrap();
    let mut report = submit(&state, preview, ImportAction::Import, &Default::default());
    packages.publish(&mut report);
    assert_eq!(report.items[0].status, ImportStatus::Failed);
    assert!(report.items[0].error.is_some());
    assert_eq!(state.library.inventory().unwrap().assets.len(), 1);
    fs::remove_dir(&cached).unwrap();
    let (preview, packages) = check(&state, base, &catalog, &path);
    let mut report = submit(&state, preview, ImportAction::Import, &Default::default());
    packages.publish(&mut report);
    assert_eq!(report.items[0].status, ImportStatus::AlreadyPresent);
    assert!(catalog.project(&state, base).unwrap().voices[0].installed);
}
