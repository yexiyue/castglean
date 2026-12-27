use super::*;
use talechime::{VoiceLibrary, VoiceSource};
fn sample(text: &str, n: i16) -> VoiceCandidate {
    let wav = super::super::editing::encode(
        16000,
        1,
        (0..24000).map(|i| if i % 2 == 0 { n } else { -n }),
    )
    .unwrap();
    VoiceCandidate::new(
        "fixture",
        "测试",
        wav,
        text,
        Some("公开测试"),
        VoiceSource::Imported,
    )
    .unwrap()
}
fn setup() -> (tempfile::TempDir, VoiceLibrary, VoiceAsset) {
    let temp = tempfile::tempdir().unwrap();
    let lib = VoiceLibrary::open(temp.path().join("voices-v3")).unwrap();
    let a = lib.save_candidate(&sample("原声", 1500)).unwrap();
    (temp, lib, a)
}
fn proof(heard: bool) -> Evidence {
    Evidence {
        candidate: std::sync::Arc::new(sample("第二条", 2200)),
        source: "file",
        heard,
    }
}
fn add() -> ReferenceEdit {
    ReferenceEdit::Add {
        candidate: "test".into(),
        label: "生气".into(),
        parent: None,
    }
}
fn key() -> String {
    uuid::Uuid::new_v4().to_string()
}
fn edit(
    l: &VoiceLibrary,
    a: &VoiceAsset,
    r: u32,
    e: ReferenceEdit,
) -> Result<ReferenceSet, String> {
    disk::update(l, a, r, &key(), &e, || Ok(Some(proof(true)))).map(|v| v.0)
}
#[test]
fn legacy_projection_and_exactly_one_publication() {
    let (temp, l, a) = setup();
    let old = disk::read(&l, &a).unwrap().set;
    assert_eq!(old.revision, 0);
    assert_eq!(old.anchor, old.default_version);
    assert!(!temp.path().join("clone-references-v1").exists());
    let k = key();
    let (set, first) = disk::update(&l, &a, 0, &k, &add(), || Ok(Some(proof(false)))).unwrap();
    assert!(first);
    assert_eq!(set.versions.len(), 2);
    let other = set.versions[1].id.clone();
    assert!(
        !disk::update(&l, &a, 0, &k, &add(), || panic!(
            "replay must not need session candidate"
        ))
        .unwrap()
        .1
    );
    assert!(
        disk::update(
            &l,
            &a,
            0,
            &k,
            &ReferenceEdit::Default {
                version: other.clone()
            },
            || Ok(None)
        )
        .is_err()
    );
    assert!(edit(&l, &a, 0, add()).is_err());
    assert!(edit(&l, &a, 1, add()).is_err());
    assert_eq!(l.inventory().unwrap().assets.len(), 1);
    let map = || ReferenceEdit::Map {
        cue: NarrationCue::Anger,
        version: Some(other.clone()),
    };
    assert!(edit(&l, &a, 1, map()).is_err());
    let confirm = ReferenceEdit::Confirm {
        version: other.clone(),
        candidate: "test".into(),
    };
    assert!(disk::update(&l, &a, 1, &key(), &confirm, || Ok(Some(proof(false)))).is_err());
    edit(&l, &a, 1, confirm).unwrap();
    let frozen = edit(&l, &a, 2, map()).unwrap().freeze(true);
    assert!(frozen.valid());
    assert_eq!(frozen.select(Some(NarrationCue::Anger)), other);
    assert_eq!(frozen.select(Some(NarrationCue::Joy)), a.fingerprint());
    assert!(
        edit(
            &l,
            &a,
            3,
            ReferenceEdit::Delete {
                version: other.clone()
            }
        )
        .is_err()
    );
    let next = edit(
        &l,
        &a,
        3,
        ReferenceEdit::Default {
            version: other.clone(),
        },
    )
    .unwrap();
    assert_eq!(next.default_version, other);
    assert_eq!(frozen.select(None), a.fingerprint());
    let reopened = VoiceLibrary::open(l.root()).unwrap();
    assert_eq!(
        disk::read(&reopened, &a).unwrap().set.default_version,
        other
    );
    assert_eq!(
        load(&l, a.id(), &other).unwrap().wav(),
        proof(true).candidate.wav()
    );
    assert!(
        edit(
            &l,
            &a,
            4,
            ReferenceEdit::Delete {
                version: a.fingerprint().into()
            }
        )
        .is_err()
    );
    assert!(edit(&l, &a, 4, ReferenceEdit::Delete { version: other }).is_err());
}

#[test]
fn replacement_keeps_parent_and_exports_only_selected_recording() {
    let (temp, l, a) = setup();
    let set = edit(
        &l,
        &a,
        0,
        ReferenceEdit::Add {
            candidate: "c".into(),
            label: "激动".into(),
            parent: Some(a.fingerprint().into()),
        },
    )
    .unwrap();
    let v = &set.versions[1];
    assert_eq!(v.parent.as_deref(), Some(a.fingerprint()));
    assert_eq!(set.default_version, a.fingerprint());
    let (pool, id) = disk::location(&l, a.id(), &v.id).unwrap();
    let package = temp.path().join("single.voice");
    let control = talechime::TransferControl::default();
    pool.export_bundle(
        &[id.parse().unwrap()],
        &package,
        talechime::ExportTarget::CreateNew,
        talechime::TransferLimits::default(),
        &control,
    )
    .unwrap();
    let target = VoiceLibrary::open(temp.path().join("other")).unwrap();
    let preview = target
        .inspect_import(&[package], talechime::TransferLimits::default(), &control)
        .unwrap();
    assert_eq!(preview.entries().len(), 1);
    let entry = preview.entries()[0].index;
    let plan = target
        .plan_import(
            preview,
            vec![talechime::ImportDecision {
                entry,
                action: talechime::ImportAction::Import,
            }],
        )
        .unwrap();
    let _report = target.import_selected(plan, &control);
    let (imported, wav) = target.load(&id).unwrap();
    assert_eq!(imported.transcript(), "第二条");
    assert_eq!(wav, proof(true).candidate.wav());
    let restored = edit(
        &l,
        &a,
        1,
        ReferenceEdit::Delete {
            version: v.id.clone(),
        },
    )
    .unwrap();
    assert_eq!(restored.versions.len(), 1);
    assert!(pool.get(&id).is_err());
    assert_eq!(l.get(a.id()).unwrap().fingerprint(), a.fingerprint());
}

fn reference_dir(temp: &tempfile::TempDir) -> std::path::PathBuf {
    std::fs::read_dir(temp.path().join("clone-references-v1"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path()
}

#[test]
fn marker_failure_aborts_first_publication_and_allows_retry() {
    let (temp, l, a) = setup();
    let k = key();
    let result = disk::update(&l, &a, 0, &k, &add(), || {
        // Block marker creation after the legacy read, before publication.
        std::fs::create_dir(reference_dir(&temp).join(".published")).unwrap();
        Ok(Some(proof(false)))
    });
    assert_eq!(result.err().as_deref(), Some(MISSING));
    let dir = reference_dir(&temp);
    assert!(!dir.join("manifest.json").exists());
    std::fs::remove_dir(dir.join(".published")).unwrap();
    assert_eq!(disk::read(&l, &a).unwrap().set.revision, 0);
    let (_, written) = disk::update(&l, &a, 0, &k, &add(), || Ok(Some(proof(false)))).unwrap();
    assert!(written);
    assert!(dir.join(".published").is_file());
}

#[test]
fn marker_failure_preserves_previous_manifest_and_snapshot() {
    let (temp, l, a) = setup();
    let added = edit(&l, &a, 0, add()).unwrap();
    let id = &added.versions[1].id;
    let dir = reference_dir(&temp);
    let path = dir.join("manifest.json");
    let previous = std::fs::read(&path).unwrap();
    let marker = dir.join(".published");
    std::fs::remove_file(&marker).unwrap();
    std::fs::create_dir(&marker).unwrap();
    let delete = ReferenceEdit::Delete {
        version: id.clone(),
    };
    assert_eq!(edit(&l, &a, 1, delete).err().as_deref(), Some(MISSING));
    assert_eq!(std::fs::read(path).unwrap(), previous);
    disk::recover(&l, &a);
    assert_eq!(
        load(&l, a.id(), id).unwrap().wav(),
        proof(true).candidate.wav()
    );
}

#[test]
fn valid_manifest_allows_reclaiming_an_unpublished_addition() {
    let (temp, l, a) = setup();
    edit(
        &l,
        &a,
        0,
        ReferenceEdit::Rename {
            version: a.fingerprint().into(),
            label: "原声".into(),
        },
    )
    .unwrap();
    let path = reference_dir(&temp).join("manifest.json");
    let previous = std::fs::read(&path).unwrap();
    let added = edit(&l, &a, 1, add()).unwrap();
    std::fs::write(path, previous).unwrap();
    disk::recover(&l, &a);
    assert!(load(&l, a.id(), &added.versions[1].id).is_err());
    assert!(load(&l, a.id(), a.fingerprint()).is_ok());
}

#[test]
fn lost_or_corrupt_manifest_preserves_bound_audio_even_without_marker() {
    let (temp, l, a) = setup();
    let added = edit(&l, &a, 0, add()).unwrap();
    let id = &added.versions[1].id;
    let dir = reference_dir(&temp);
    let path = dir.join("manifest.json");
    std::fs::write(&path, b"{").unwrap();
    disk::recover(&l, &a);
    assert!(disk::read(&l, &a).is_err());
    assert_eq!(load(&l, a.id(), id).unwrap().asset().fingerprint(), id);
    std::fs::remove_file(path).unwrap();
    disk::recover(&l, &a);
    assert!(load(&l, a.id(), id).is_ok());
    // Past publishers ignored marker failures. Missing both files is ambiguous.
    std::fs::remove_file(dir.join(".published")).unwrap();
    disk::recover(&l, &a);
    assert!(disk::read(&l, &a).is_err());
    assert!(edit(&l, &a, 0, add()).is_err());
    assert!(!dir.join("manifest.json").exists());
    assert_eq!(
        load(&l, a.id(), id).unwrap().wav(),
        proof(true).candidate.wav()
    );
    assert!(load(&l, a.id(), a.fingerprint()).is_ok());
}
#[test]
fn concurrent_writers_cannot_publish_two_defaults() {
    let (_temp, l, a) = setup();
    let set = edit(&l, &a, 0, add()).unwrap();
    let winners = std::thread::scope(|s| {
        let threads: Vec<_> = set
            .versions
            .iter()
            .map(|v| {
                let library = l.clone();
                let anchor = a.clone();
                s.spawn(move || {
                    edit(
                        &library,
                        &anchor,
                        1,
                        ReferenceEdit::Default {
                            version: v.id.clone(),
                        },
                    )
                    .is_ok()
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|h| h.join().unwrap())
            .filter(|ok| *ok)
            .count()
    });
    assert_eq!(winners, 1);
    assert_eq!(disk::read(&l, &a).unwrap().set.revision, 2);
}

#[test]
fn official_material_is_read_only_and_additions_revoke_personal_casting_once() {
    use crate::voices::{PersonalCasting, VoiceState};
    let (_temp, l, a) = setup();
    let reserved = std::collections::HashSet::from([a.fingerprint().to_string()]);
    assert!(!commands::personal(&a, &reserved));
    assert!(commands::personal(&a, &Default::default()));
    let state = VoiceState::new(l.root().to_path_buf()).unwrap();
    let grant = || {
        state.permissions.lock().unwrap().insert(
            a.id().to_string(),
            (a.fingerprint().to_string(), PersonalCasting::Unspecified),
        );
    };
    let k = key();
    let mut events = vec![];
    for _ in 0..2 {
        grant();
        let (set, written) = disk::update(&l, &a, 0, &k, &add(), || Ok(Some(proof(true)))).unwrap();
        if written {
            events.push(commands::addition(&state, a.id(), &set, false));
            assert!(state.permissions.lock().unwrap().is_empty());
            assert_eq!(
                commands::addition(&state, a.id(), &set, true).0,
                "voice_reference_replaced"
            );
        }
    }
    assert_eq!(
        events,
        vec![(
            "voice_reference_added",
            serde_json::json!({"clone_schema":1,"reference_count_bucket":"2","emotion_mapped":false})
        )]
    );
    assert!(state.permissions.lock().unwrap().contains_key(a.id()));
}
