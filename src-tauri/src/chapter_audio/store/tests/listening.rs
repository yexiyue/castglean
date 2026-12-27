use super::*;
use crate::chapter_audio::{
    NarrationCue,
    arrangement::{self, ChapterPauseEdit},
    listening::resolve,
    playback,
};
use crate::voices::versions::{FrozenVersions, ReferenceMapping};

fn set_reference(unit: &mut PlannedUnit, binding: &str, id: &str, fingerprint: &str) {
    unit.voice = id.into();
    let config = unit.config.as_mut().unwrap();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-base".into();
    config.reference = Some(plan::Reference {
        binding_id: binding.into(),
        binding_revision: 1,
        id: id.into(),
        fingerprint: fingerprint.repeat(64),
    });
}

async fn mixed(db: &DatabaseConnection) -> Plan {
    current_plan(db, 12).await;
    let versions = FrozenVersions {
        revision: 2,
        default_version: "b".repeat(64),
        mappings: vec![ReferenceMapping {
            cue: NarrationCue::Anger,
            version: "c".repeat(64),
        }],
    };
    let content = serde_json::json!({
        "formatVersion":4, "voice":{"kind":"library","id":"voice-a"},
        "cloneRoute":{"backend":"qwen","model":"1.7b-base","revision":"test-model:test-text",
                      "fingerprint":"a".repeat(64),"versions":versions},
        "origin":null,"updatedAt":"1"
    });
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO voice_bindings VALUES ('binding','p','character','speaker',1,?)",
        [content.to_string().into()],
    ))
    .await
    .unwrap();
    let mut input = plan(4);
    for (unit, fingerprint) in input.units[2..].iter_mut().zip(["b", "c"]) {
        unit.target = BindingTarget::Character {
            character_id: "speaker".into(),
        }
        .into();
        set_reference(unit, "binding", "voice-a", fingerprint);
    }
    insert(db, "base", "p", "c", &input, SourceCheck::Fixture)
        .await
        .unwrap();
    input
}

#[tokio::test]
async fn playback_entries_resolve_only_their_own_frozen_audio_after_recasting() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    mixed(&db).await;
    assert_eq!(generated(&db, &state, "base").await.adoption, "adopted");
    arrangement::edit(
        &db,
        "p",
        "base",
        0,
        "pause",
        ChapterPauseEdit::Set {
            after_index: 2,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    db.execute_unprepared("DELETE FROM voice_bindings WHERE project_id='p'")
        .await
        .unwrap();
    let reopened = audio_state(&root);
    recover(&db, &reopened).await.unwrap();
    let playback = playback::prepare(&db, &reopened, "p", "base", 0, false)
        .await
        .unwrap();
    let [preset, calm, pause, angry] = playback.entries.as_slice() else {
        panic!("expected three spoken entries and one pause");
    };
    assert_eq!(pause.pause_after, Some(calm.unit_index));
    let spoken = resolve(&db, "base", preset.unit_index, &preset.media_id)
        .await
        .unwrap();
    assert!(spoken.narrator && spoken.reference.is_none());
    for (entry, version) in [(calm, "b"), (angry, "c")] {
        let spoken = resolve(&db, "base", entry.unit_index, &entry.media_id)
            .await
            .unwrap();
        assert_eq!(
            (spoken.project.as_str(), spoken.chapter.as_str()),
            ("p", "c")
        );
        assert_eq!(spoken.duration_ms, entry.duration_ms);
        assert!(!spoken.narrator);
        assert_eq!(
            spoken.reference,
            Some(("voice-a".into(), version.repeat(64)))
        );
    }
    crate::telemetry::cloning::assert_played_version(
        &db,
        "base",
        angry.unit_index,
        &angry.media_id,
    )
    .await;
    for (index, media) in [
        (0, &calm.media_id),
        (calm.unit_index, &angry.media_id),
        (pause.unit_index, &pause.media_id),
        (u32::MAX, &calm.media_id),
    ] {
        assert!(resolve(&db, "base", index, media).await.is_none());
    }
}

#[tokio::test]
async fn inherited_media_follows_adoption_and_readoption_without_changing_reference() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    let input = mixed(&db).await;
    let base = generated(&db, &state, "base").await;
    let original = units(&db, "base").await.unwrap();
    let old = original[2].media_id.as_deref().unwrap();
    let scope = retake_scope(&original, &[3]).unwrap();
    derive(
        &db,
        &state,
        Derivation {
            run_id: "take",
            project_id: "p",
            chapter_id: "c",
            plan: &input,
            parent: &base,
            kind: ChapterAudioKind::Retake,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    let staged = units(&db, "take").await.unwrap();
    let inherited = staged[2].media_id.as_deref().unwrap();
    assert_ne!(old, inherited);
    assert!(resolve(&db, "take", 2, inherited).await.is_none());
    assert_eq!(generated(&db, &state, "take").await.adoption, "pending");
    let finished = units(&db, "take").await.unwrap();
    let recorded = finished[3].media_id.as_deref().unwrap();
    assert!(resolve(&db, "take", 3, recorded).await.is_none());
    assert!(resolve(&db, "take", 2, inherited).await.is_none());
    for (chosen, media, other, wrong) in [
        ("take", inherited, "base", old),
        ("base", old, "take", inherited),
    ] {
        decide(
            &db,
            &state,
            "p",
            chosen,
            chosen,
            Decision::Adopt { sources: None },
        )
        .await
        .unwrap();
        let spoken = resolve(&db, chosen, 2, media).await.unwrap();
        assert_eq!(spoken.reference, Some(("voice-a".into(), "b".repeat(64))));
        assert!(resolve(&db, chosen, 2, wrong).await.is_none());
        assert!(resolve(&db, other, 2, wrong).await.is_none());
        assert_eq!(
            resolve(&db, "take", 3, recorded).await.is_some(),
            chosen == "take"
        );
    }
}

#[tokio::test]
async fn buffered_playback_requires_a_committed_unit_and_valid_snapshot() {
    let (_root, db) = db().await;
    let mut input = plan(2);
    input.version_id = None;
    input.units[0].config = Some(UnitConfig::fixture());
    set_reference(&mut input.units[0], "b", "voice-b", "b");
    insert(&db, "live", "p", "c", &input, SourceCheck::Fixture)
        .await
        .unwrap();
    set_stage(&db, "live", ChapterAudioStatus::Running, "generating")
        .await
        .unwrap();
    let media = media_id();
    let check = || resolve(&db, "live", 0, &media);
    assert!(check().await.is_none());
    let first = &units(&db, "live").await.unwrap()[0];
    complete_unit(&db, "live", &first.id, Some((&media, 1250.5)))
        .await
        .unwrap();
    let spoken = check().await.unwrap();
    assert!(spoken.narrator);
    assert_eq!(spoken.reference, Some(("voice-b".into(), "b".repeat(64))));
    assert_eq!(spoken.duration_ms, 1250.5);
    for status in [
        "cancelling",
        "cancelled",
        "failed",
        "interrupted",
        "succeeded",
    ] {
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_runs SET status=? WHERE id='live'",
            [status.into()],
        ))
        .await
        .unwrap();
        assert!(check().await.is_none(), "{status} without adoption");
    }
    db.execute_unprepared("UPDATE chapter_audio_runs SET status='running' WHERE id='live'")
        .await
        .unwrap();
    assert!(check().await.is_some());
    for change in [
        "duration_ms=0",
        "duration_ms=NULL",
        "duration_ms=100, status='empty'",
        "status='done', voice='voice-a'",
        "voice='voice-b', config=NULL",
    ] {
        db.execute_unprepared(&format!(
            r#"UPDATE chapter_audio_units SET {change} WHERE "index"=0"#
        ))
        .await
        .unwrap();
        assert!(check().await.is_none(), "{change}");
    }
}
