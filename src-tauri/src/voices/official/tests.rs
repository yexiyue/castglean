use super::{
    VoiceState,
    catalog::{Pin, digest},
    download,
};
use serde_json::{Value, json};

mod local;
mod published;
mod rehearsal;

fn manifest() -> Value {
    let hash = digest(b"test");
    json!({"version":1,"stage":"pilot","release":"0.0.1","minClient":"0.0.1","groups":{"test":["test-01"]},
        "voices":[{"id":"test-01","asset":"fixture","name":"测试","age":"青年","gender":"男","pitch":"低","timbre":"清朗","tags":["测试"],
        "license":{"terms":"test","source":"fixture","attribution":"test","permissions":["redistribution","preview","cloning","synthesis"]},
        "previewIndex":0,"matrix":[{"status":"passed","model":"a","engine":"qwen","revision":"r","device":"metal","language":"zh","use":"clone"},{"status":"untested","model":"b","engine":"qwen","revision":"r","device":"cpu","language":"zh","use":"clone"}],
        "fingerprint":hash,"assetDigest":hash,"referenceSha256":hash,"transcriptSha256":hash,
        "files":{"package":{"path":"voices/test/test-01.voice","bytes":4,"sha256":hash},
        "preview":{"path":"voices/test/test-01.wav","bytes":4,"sha256":hash},
        "license":{"path":"voices/test/test-01.license.json","bytes":4,"sha256":hash}}}]})
}
fn pin(value: Value) -> Pin {
    let json = Box::leak(serde_json::to_vec(&value).unwrap().into_boxed_slice());
    Pin {
        repo: "test/fixture",
        commit: "a".repeat(40).leak(),
        sha256: digest(json).leak(),
        json,
    }
}
#[test]
fn rejects_bad_snapshot_and_withdrawn_ids() {
    let mut bad = pin(manifest());
    bad.sha256 = "bad";
    assert!(bad.load().is_err());
    for (key, value) in [
        ("/version", json!(2)),
        ("/voices/0/previewIndex", json!(1)),
        ("/voices/0/previewIndex", json!(99)),
        ("/voices/0/files/package/path", json!("../test-01.voice")),
        ("/voices/0/files/package/path", json!("test-01.voice")),
        (
            "/voices/0/files/preview/path",
            json!("voices/other/test-01.wav"),
        ),
        (
            "/voices/0/files/license/path",
            json!("voices/test/test-02.license.json"),
        ),
        (
            "/voices/0/files/package/path",
            json!("voices/test/../test/test-01.voice"),
        ),
        ("/voices/0/files/preview/bytes", json!(6291457)),
        ("/voices/0/license/permissions", json!([])),
    ] {
        let mut m = manifest();
        *m.pointer_mut(key).unwrap() = value;
        assert!(pin(m).load().is_err());
    }
    let mut duplicate = manifest();
    let mut other = duplicate["voices"][0].clone();
    other["id"] = json!("test-02");
    other["asset"] = json!("fixture-02");
    for entry in other["files"].as_object_mut().unwrap().values_mut() {
        entry["path"] = json!(
            entry["path"]
                .as_str()
                .unwrap()
                .replace("test-01", "test-02")
        );
    }
    duplicate["voices"].as_array_mut().unwrap().push(other);
    duplicate["groups"]["test"] = json!(["test-01", "test-02"]);
    assert!(pin(duplicate).load().is_err());
    let snapshot = pin(manifest()).load().unwrap();
    assert!(
        snapshot
            .select(&["test-01".into(), "withdrawn".into()])
            .is_err()
    );
    assert!(snapshot.select(&[]).is_err());
    assert!(
        snapshot
            .select(&["test-01".into(), "test-01".into()])
            .is_err()
    );
}
#[test]
fn cached_preview_must_still_match() {
    let tmp = tempfile::tempdir().unwrap();
    let snapshot = pin(manifest()).load().unwrap();
    let file = &snapshot.find("test-01").unwrap().files.preview;
    let path = download::artifact(tmp.path(), file).unwrap();
    assert_eq!(
        path,
        tmp.path()
            .join("official-voices-v1")
            .join(&file.sha256)
            .join("test-01.wav")
    );
    std::fs::write(&path, b"test").unwrap();
    assert!(download::read(&path, file).unwrap().is_some());
    std::fs::write(&path, b"evil").unwrap();
    assert!(download::read(&path, file).unwrap().is_none());
}
#[test]
fn verified_cached_package_counts_toward_retrieval_without_network() {
    let tmp = tempfile::tempdir().unwrap();
    let pin = pin(manifest());
    let snapshot = pin.load().unwrap();
    let file = &snapshot.find("test-01").unwrap().files.package;
    let cache = download::Cache {
        data: tmp.path().join("data"),
        cache: tmp.path().join("cache"),
        pin,
    };
    let path = download::artifact(&cache.data, file).unwrap();
    std::fs::write(&path, b"test").unwrap();
    let mut observed = Vec::new();
    let (selected, data) =
        tauri::async_runtime::block_on(cache.fetch(file, |count| observed.push(count))).unwrap();
    assert_eq!(path, selected);
    assert_eq!(data, b"test");
    assert_eq!(observed, [file.bytes]);
}
fn release_fixture(base: &std::path::Path) -> (std::path::PathBuf, Value, Vec<u8>) {
    use talechime::{ExportTarget, TransferControl, VoiceLibrary, VoiceSource};
    let source = VoiceLibrary::open(base.join("source")).unwrap();
    let mut wav = std::io::Cursor::new(Vec::new());
    let mut writer = hound::WavWriter::new(
        &mut wav,
        hound::WavSpec {
            channels: 1,
            sample_rate: 24000,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        },
    )
    .unwrap();
    for _ in 0..24000 {
        writer.write_sample(100_i16).unwrap();
    }
    writer.finalize().unwrap();
    let a = source
        .create(
            "fixture",
            "测试",
            wav.get_ref(),
            "测试",
            None,
            VoiceSource::Imported,
        )
        .unwrap();
    let package = base.join("test-01.voice");
    let control = TransferControl::default();
    source
        .export_bundle(
            &["fixture".parse().unwrap()],
            &package,
            ExportTarget::CreateNew,
            Default::default(),
            &control,
        )
        .unwrap();
    let bytes = std::fs::read(&package).unwrap();
    let mut m = manifest();
    let v = &mut m["voices"][0];
    v["files"]["package"]["bytes"] = json!(bytes.len());
    v["files"]["package"]["sha256"] = json!(digest(&bytes));
    v["assetDigest"] = json!(a.asset_digest());
    v["fingerprint"] = json!(a.fingerprint());
    v["referenceSha256"] = json!(digest(wav.get_ref()));
    v["transcriptSha256"] = json!(digest("测试".as_bytes()));
    (package, m, wav.into_inner())
}

#[test]
fn cancelled_selection_and_restart_after_import_as_new() {
    use talechime::{ImportAction, ImportDecision, TransferControl, VoiceSource};
    let tmp = tempfile::tempdir().unwrap();
    let base = tmp.path();
    let (package, mut m, wav) = release_fixture(base);
    let bytes = std::fs::read(&package).unwrap();
    let control = TransferControl::default();
    let initial = pin(m.clone());
    m["release"] = json!("0.0.2");
    m["voices"][0]["license"]["attribution"] = json!("updated");
    let expanded = pin(m.clone());
    let mut unsupported = m.clone();
    unsupported["voices"][0]["matrix"][0]["device"] = json!("unverified");
    let unsupported = pin(unsupported);
    m["voices"][0]["files"]["package"]["sha256"] = json!(digest(b"other package"));
    let changed = pin(m);
    let dir = download::directory(base, initial.sha256).unwrap();
    let catalog = initial.load().unwrap();
    let file = &catalog.find("test-01").unwrap().files.package;
    let path = download::artifact(base, file).unwrap();
    std::fs::rename(package, &path).unwrap();
    let open = || VoiceState::new(base.join("target")).unwrap();
    let status = |state: &VoiceState| {
        initial.load().unwrap().project(state, base).unwrap().voices[0].installed
    };
    let state = open();
    state
        .library
        .create("fixture", "已有", &wav, "其他", None, VoiceSource::Imported)
        .unwrap();
    let selection = state.select_files(vec![path.clone()]).unwrap();
    state
        .transfers
        .lock()
        .unwrap()
        .release_selection(selection.id);
    let cancelled = TransferControl::default();
    cancelled.cancel();
    assert!(
        state
            .library
            .inspect_import(std::slice::from_ref(&path), Default::default(), &cancelled)
            .is_err()
    );
    assert!(!status(&state));
    let preview = state
        .library
        .inspect_import(std::slice::from_ref(&path), Default::default(), &control)
        .unwrap();
    let plan = state
        .library
        .plan_import(
            preview,
            vec![ImportDecision {
                entry: 0,
                action: ImportAction::ImportAsNew,
            }],
        )
        .unwrap();
    let report = state.library.import_selected(plan, &control);
    assert_eq!(report.items.len(), 1);
    drop(state);
    let state = open();
    assert!(status(&state));
    std::fs::remove_file(dir.join("test-01.installed.json")).unwrap();
    assert!(status(&state));
    let before = initial.load().unwrap().roles(&state, base).unwrap();
    state
        .library
        .describe(before[0].id(), Some("我的说明"))
        .unwrap();
    let new_dir = download::directory(base, expanded.sha256).unwrap();
    let new_receipt = new_dir.join("test-01.installed.json");
    assert!(!new_receipt.exists());
    std::fs::write(&path, b"damaged").unwrap();
    assert!(
        !expanded
            .load()
            .unwrap()
            .project(&state, base)
            .unwrap()
            .voices[0]
            .installed
    );
    assert!(!new_receipt.exists());
    std::fs::write(&path, &bytes).unwrap();
    let updated = expanded.load().unwrap().project(&state, base).unwrap();
    assert!(updated.voices[0].installed);
    assert_eq!(updated.voices[0].attribution, "updated");
    assert!(new_receipt.exists());
    let refreshed = expanded.load().unwrap().roles(&state, base).unwrap();
    assert_eq!(refreshed[0].id(), before[0].id());
    assert_eq!(refreshed[0].description(), Some("我的说明"));
    let measured = crate::voices::analysis::VoiceAnalysis {
        hz: 120,
        span: 7,
        balance: -18,
        gender: None,
        band: None,
        gender_checked: false,
        age_checked: false,
        ecapa_v1: Some([36, -41]),
    };
    state
        .analysis
        .save(refreshed[0].fingerprint(), measured)
        .unwrap();
    let view = expanded.load().unwrap().project(&state, base).unwrap();
    assert_eq!(view.voices[0].analysis, Some(measured));
    let grant = crate::voices::PersonalPermission {
        id: refreshed[0].id().into(),
        fingerprint: refreshed[0].fingerprint().into(),
        mode: crate::voices::PersonalCasting::Female,
    };
    assert!(
        state
            .set_permission(
                &expanded.load().unwrap().reserved_fingerprints(),
                grant.clone()
            )
            .is_err()
    );
    state.set_permission(&Default::default(), grant).unwrap();
    let candidates =
        |release: Pin| state.casting_candidates(release.load().unwrap().reviewed(&state, base));
    let current = candidates(expanded);
    assert_eq!(current.len(), 1);
    assert_eq!(current[0].gender, Some(crate::voices::VoiceGender::Male));
    assert_eq!(current[0].analysis, Some(measured));
    assert!(candidates(unsupported).is_empty());
    assert!(candidates(changed).is_empty());
    assert!(
        changed
            .load()
            .unwrap()
            .roles(&state, base)
            .unwrap()
            .is_empty()
    );
    std::fs::remove_file(path).unwrap();
    assert!(status(&state));
    assert_eq!(state.library.list().unwrap().len(), 2);
    let roles = initial.load().unwrap().roles(&state, base).unwrap();
    assert_eq!(roles.len(), 1);
    assert_ne!(roles[0].id(), "fixture");
    use crate::engine::InferenceDevice::{Cpu, Metal};
    let test_model = |model: &str, revision: &str, device| crate::voices::CloneModel {
        backend: "qwen".into(),
        model: model.into(),
        revision: revision.into(),
        device,
    };
    assert!(roles[0].permits(&test_model("a", "r", Metal)));
    assert!(!roles[0].permits(&test_model("a", "r", Cpu)));
    assert!(!roles[0].permits(&test_model("a", "other", Metal)));
    assert!(!roles[0].permits(&test_model("b", "r", Cpu)));
}

#[test]
fn cancellation_is_scoped_and_allows_retry_after_failure() {
    let download = super::Download::default();
    let request = uuid::Uuid::new_v4();
    let guard = download.start(request).unwrap();
    assert!(download.start(request).is_err());
    download.cancel(uuid::Uuid::new_v4()).unwrap();
    assert!(!guard.token.is_cancelled());
    download.cancel(request).unwrap();
    assert!(guard.token.is_cancelled());
    drop(guard);
    let retried = download.start(uuid::Uuid::new_v4()).unwrap();
    download.cancel(request).unwrap();
    assert!(!retried.token.is_cancelled());
}

#[test]
fn selected_catalog_allows_measured_routes_without_implying_a_score() {
    let mut selected = manifest();
    selected["stage"] = json!("selected");
    assert!(pin(selected.clone()).load().is_err());
    let row = &mut selected["voices"][0]["matrix"][0];
    row["status"] = json!("tested");
    row["referenceRate"] = json!(24000);
    row["referenceMs"] = json!(5500);
    let snapshot = pin(selected.clone()).load().unwrap();
    let models = snapshot
        .voices
        .into_iter()
        .next()
        .unwrap()
        .approved_clones();
    assert_eq!(models.len(), 1);
    assert_eq!(models[0].device, crate::engine::InferenceDevice::Metal);
    for (field, value) in [
        ("status", json!("passed")),
        ("means", json!([5, 5, 5])),
        ("referenceRate", json!(0)),
        ("referenceMs", json!(1)),
        ("language", json!("en")),
        ("use", json!("design")),
        ("revision", json!("")),
        ("device", json!("cuda")),
    ] {
        let mut bad = selected.clone();
        bad["voices"][0]["matrix"][0][field] = value;
        assert!(pin(bad).load().is_err(), "{field}");
    }
    selected["stage"] = json!("full");
    assert!(pin(selected).load().is_err());
}
