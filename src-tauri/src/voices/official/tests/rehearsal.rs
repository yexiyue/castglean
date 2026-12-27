//! Exercise the desktop reader with the actual output of the offline release builder.
use super::{Pin, VoiceState, download};
use std::{env, fs, path::Path};
use talechime::{ImportAction, ImportDecision, ImportStatus, TransferControl};

fn fixture(root: &Path, stage: &str, hash: &str) -> Pin {
    let raw = fs::read(root.join(stage).join("catalog.json")).unwrap();
    Pin {
        repo: "test/fixture",
        commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        sha256: env::var(hash).unwrap().leak(),
        json: raw.leak(),
    }
}

fn install(source: &Path, data: &Path, cache: &Path, pin: Pin, total: usize, existing: usize) {
    let state = VoiceState::new(data.join("library")).unwrap();
    let catalog = pin.load().unwrap().project(&state, data).unwrap();
    assert_eq!(catalog.voices.len(), total);
    let ids: Vec<_> = catalog.voices.iter().map(|v| v.id.clone()).collect();
    let snapshot = pin.load().unwrap();
    let mut paths = Vec::new();
    let raw: serde_json::Value = serde_json::from_slice(pin.json).unwrap();
    let selected = raw["stage"] == "selected";
    for (item, voice) in catalog.voices.iter().zip(snapshot.select(&ids).unwrap()) {
        if selected {
            assert_eq!(item.preview_model, "qwen/1.7b-base");
            assert_eq!(item.models[0], "qwen/1.7b-base");
            assert!(item.terms.contains("仅限非商业用途"));
            assert_eq!(item.attribution, voice.terms().attribution);
        } else {
            assert_eq!(item.preview_model, "fixture/mock");
            assert_eq!(item.models, ["fixture/mock"]);
        }
        let preview = &voice.files.preview;
        let package = &voice.files.package;
        let sample = download::artifact(cache, preview).unwrap();
        let path = download::artifact(data, package).unwrap();
        if item.installed {
            // No second file transfer for the original four voices.
            assert!(voice.inspect(&state.library, &path).unwrap().is_some());
        } else {
            fs::copy(source.join(&preview.path), &sample).unwrap();
            fs::copy(source.join(&package.path), &path).unwrap();
            assert!(voice.inspect(&state.library, &path).unwrap().is_none());
            paths.push(path.clone());
        }
        assert!(download::read(&sample, preview).unwrap().is_some());
        assert!(download::read(&path, package).unwrap().is_some());
    }
    assert_eq!(paths.len(), total - existing);
    let cancelled = TransferControl::default();
    cancelled.cancel();
    assert!(
        state
            .library
            .inspect_import(&paths, Default::default(), &cancelled)
            .is_err()
    );
    assert_eq!(state.library.list().unwrap().len(), existing);
    let control = TransferControl::default();
    let preview = state
        .library
        .inspect_import(&paths, Default::default(), &control)
        .unwrap();
    let decisions = (0..paths.len())
        .map(|entry| ImportDecision {
            entry,
            action: ImportAction::Import,
        })
        .collect();
    let plan = state.library.plan_import(preview, decisions).unwrap();
    let report = state.library.import_selected(plan, &control);
    assert_eq!(report.items.len(), paths.len());
    assert!(
        report
            .items
            .iter()
            .all(|item| matches!(item.status, ImportStatus::Imported))
    );
    drop(state);

    // Simulate exit after import, before the first receipt was written.
    let state = VoiceState::new(data.join("library")).unwrap();
    let voices = pin.load().unwrap().project(&state, data).unwrap().voices;
    assert!(voices.iter().all(|v| v.installed));
    assert_eq!(state.library.list().unwrap().len(), total);
    let roles = pin.load().unwrap().roles(&state, data).unwrap();
    assert_eq!(roles.len(), total);
    assert_eq!(
        roles.iter().filter(|v| v.narrator() == Some(true)).count(),
        if selected {
            3
        } else if existing == 0 {
            2
        } else {
            4
        }
    );
}

#[test]
#[ignore = "Requires synthetic snapshots from tools/official-voices/test_voices.py"]
fn production_round_trip() {
    let source = env::var_os("TALETWILL_TEST_SNAPSHOT_DIR").unwrap();
    let root = Path::new(&source);
    let user = tempfile::tempdir().unwrap();
    let data = user.path().join("data");
    let cache = user.path().join("cache");
    let pilot = fixture(root, "pilot", "TALETWILL_TEST_PILOT_SHA");
    let full = fixture(root, "full", "TALETWILL_TEST_FULL_SHA");
    install(&root.join("pilot"), &data, &cache, pilot, 4, 0);
    install(&root.join("full"), &data, &cache, full, 32, 4);

    // Rollback restricts recommendations, but never deletes the newer local assets.
    let state = VoiceState::new(data.join("library")).unwrap();
    assert_eq!(pilot.load().unwrap().roles(&state, &data).unwrap().len(), 4);
    assert_eq!(state.library.list().unwrap().len(), 32);
}

#[test]
#[ignore = "Requires the original public 1.0.0 release snapshot"]
fn previous_installation_survives_credit_change() {
    let source = env::var_os("TALETWILL_TEST_PREVIOUS_SNAPSHOT_DIR").unwrap();
    let root = Path::new(&source);
    let previous = Pin {
        repo: "test/fixture",
        commit: "8f1aa0d0538c0d1eacaec98f7e10650aa83f5c2d",
        sha256: "98193cf26704452db84a02737dea32d8063004b23d49101f62fefcdf7df99f80",
        json: fs::read(root.join("catalog.json")).unwrap().leak(),
    };
    let current = super::super::RELEASE.unwrap();
    let user = tempfile::tempdir().unwrap();
    let data = user.path().join("data");
    install(root, &data, &user.path().join("cache"), previous, 22, 0);
    let state = VoiceState::new(data.join("library")).unwrap();
    let old = previous.load().unwrap();
    let first = &old.voices[0];
    let package = &first.files.package;
    let cached = download::artifact(&data, package).unwrap();
    let edited = &old.voices[1].asset;
    state
        .library
        .describe(edited, Some("个人备注 · 保留"))
        .unwrap();
    let before = state.library.get(&first.asset).unwrap();
    let view = || current.load().unwrap().project(&state, &data).unwrap();

    // The previous receipt alone, even next to another official file, cannot confer trust.
    fs::copy(root.join(&old.voices[1].files.package.path), &cached).unwrap();
    assert!(!view().voices[0].installed);
    fs::copy(root.join(&package.path), &cached).unwrap();
    assert!(
        current
            .load()
            .unwrap()
            .find(&first.id)
            .unwrap()
            .inspect(&state.library, &cached)
            .is_err()
    );
    let upgraded = view();
    for (prior, voice) in old.voices.iter().zip(&upgraded.voices) {
        assert_eq!(voice.local_id.as_deref(), Some(prior.asset.as_str()));
        assert_eq!(voice.attribution, "TaleTwill");
    }
    let installed = current.load().unwrap().installed_official(&state, &data);
    let rows = state.inventory(&installed).unwrap().voices;
    assert_eq!(rows.len(), 22);
    let row = rows.iter().find(|r| r.id == first.asset).unwrap();
    assert_eq!(
        row.description.as_deref(),
        before
            .description()
            .unwrap()
            .rsplit_once(" · ")
            .map(|p| p.0)
    );
    assert_eq!(
        rows.iter()
            .find(|r| r.id == *edited)
            .unwrap()
            .description
            .as_deref(),
        Some("个人备注 · 保留")
    );
    assert_eq!(
        state.library.get(&first.asset).unwrap().asset_digest(),
        before.asset_digest()
    );
    assert_eq!(
        current.load().unwrap().roles(&state, &data).unwrap().len(),
        22
    );
    assert_eq!(
        previous.load().unwrap().roles(&state, &data).unwrap().len(),
        22
    );
}

#[test]
#[ignore = "Requires the separately pinned 22-voice release snapshot"]
fn selected_round_trip() {
    let root = env::var_os("TALETWILL_TEST_SNAPSHOT_DIR").unwrap();
    let root = Path::new(&root);
    let pin = fixture(root, "", "TALETWILL_TEST_SELECTED_SHA");
    let user = tempfile::tempdir().unwrap();
    let data = user.path().join("data");
    let cache = user.path().join("cache");
    install(root, &data, &cache, pin, 22, 0);
    let state = VoiceState::new(data.join("library")).unwrap();
    let snapshot = pin.load().unwrap();
    let cached = download::Cache {
        pin,
        data: data.clone(),
        cache,
    };
    let roles = pin.load().unwrap().roles(&state, &data).unwrap();
    let raw: serde_json::Value = serde_json::from_slice(pin.json).unwrap();
    for (voice, public) in snapshot
        .voices
        .iter()
        .zip(raw["voices"].as_array().unwrap())
    {
        let role = roles.iter().find(|r| r.id() == voice.asset).unwrap();
        assert_eq!(role.fingerprint(), voice.fingerprint);
        for row in public["matrix"].as_array().unwrap() {
            let model = crate::voices::CloneModel {
                backend: row["engine"].as_str().unwrap().to_owned(),
                model: row["model"].as_str().unwrap().to_owned(),
                revision: row["revision"].as_str().unwrap().to_owned(),
                device: match row["device"].as_str().unwrap() {
                    "cpu" => crate::engine::InferenceDevice::Cpu,
                    "metal" => crate::engine::InferenceDevice::Metal,
                    _ => panic!("unverified device"),
                },
            };
            assert_eq!(role.permits(&model), row["status"] == "tested");
        }
        let package = &voice.files.package;
        let path = download::artifact(&data, package).unwrap();
        assert_eq!(
            voice.inspect(&state.library, &path).unwrap().as_deref(),
            Some(voice.asset.as_str())
        );
        let (asset, _) = state.library.load(&voice.asset).unwrap();
        assert!(asset.description().unwrap().contains("仅限非商业用途"));
        for file in [package, &voice.files.preview] {
            let mut observed = Vec::new();
            let (_, bytes) =
                tauri::async_runtime::block_on(cached.fetch(file, |count| observed.push(count)))
                    .unwrap();
            assert_eq!(observed, [file.bytes]);
            assert_eq!(bytes, fs::read(root.join(&file.path)).unwrap());
        }
    }
    let first = &snapshot.voices[0];
    let package = &first.files.package;
    let path = download::artifact(&data, package).unwrap();
    let mut broken = fs::read(&path).unwrap();
    broken[0] ^= 0xff;
    fs::write(&path, &broken).unwrap();
    assert!(download::read(&path, package).unwrap().is_none());
    assert!(first.inspect(&state.library, &path).is_err());
    // Withdrawn releases cannot expand the casting set or delete the user's own files.
    let mut withdrawn = pin.load().unwrap();
    withdrawn.voices.remove(0);
    assert!(withdrawn.find(&first.id).is_err());
    assert_eq!(withdrawn.roles(&state, &data).unwrap().len(), 21);
    assert_eq!(pin.load().unwrap().roles(&state, &data).unwrap().len(), 22);
    assert_eq!(state.library.list().unwrap().len(), 22);
}
