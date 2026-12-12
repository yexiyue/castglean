use super::*;

#[tokio::test]
async fn completed_recordings_require_readable_media_in_every_nonempty_unit() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    current_plan(&db, 9).await;
    for id in ["r1", "r2"] {
        insert(&db, id, "p", "c", &plan(3), SourceCheck::Fixture)
            .await
            .unwrap();
        generated(&db, &state, id).await;
    }
    let mode = Some(ChapterAudioMode::MultiRole);
    let adopted = adopted(&db, "p", "c", mode).await.unwrap().unwrap();
    assert_eq!(adopted.id, "r2");
    assert!(complete(&db, &state, &adopted).await.unwrap());
    let path = state.unit_path("r2", 2);
    let length = std::fs::metadata(&path).unwrap().len();
    std::fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_len(length - 2)
        .unwrap();
    assert!(!complete(&db, &state, &adopted).await.unwrap());
    assert_eq!(
        latest_playable(&db, &state, "p", "c", mode)
            .await
            .unwrap()
            .unwrap()
            .id,
        "r1"
    );
    std::fs::remove_file(path).unwrap();
    assert!(!complete(&db, &state, &adopted).await.unwrap());
}

#[tokio::test]
async fn listening_reuses_a_complete_adopted_recording_across_cast_changes() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    current_plan(&db, 9).await;
    insert(&db, "recording", "p", "c", &plan(3), SourceCheck::Fixture)
        .await
        .unwrap();
    generated(&db, &state, "recording").await;
    let mut recast = plan(3);
    recast.units[1].voice = "zm_001".into();
    let source = crate::chapter_analysis::SourceBinding {
        project_id: "p".into(),
        chapter_id: "c".into(),
        source_id: "s".into(),
        sha256: "sha".into(),
        start: 0,
        end: 9,
    };
    let mode = ChapterAudioMode::MultiRole;
    let check = |mode| reusable_recording(&db, &state, &source, mode);
    let reused = check(mode).await.unwrap().unwrap();
    assert_eq!(reused.id, "recording");
    assert!(!plan_matches(
        &reused,
        &recast,
        &units(&db, &reused.id).await.unwrap()
    ));
    assert!(check(ChapterAudioMode::Narrator).await.unwrap().is_none());
    let different_range = crate::chapter_analysis::SourceBinding {
        end: 6,
        ..source.clone()
    };
    assert!(
        reusable_recording(&db, &state, &different_range, mode)
            .await
            .unwrap()
            .is_none()
    );
    std::fs::remove_file(state.unit_path("recording", 1)).unwrap();
    assert!(check(mode).await.unwrap().is_none());
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE chapters SET end = 6 WHERE id = 'c'",
    ))
    .await
    .unwrap();
    assert!(!matches_current_source(&db, &reused).await.unwrap());
}

#[tokio::test]
async fn status_view_hides_products_without_files() {
    let (root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(2), SourceCheck::Fixture)
        .await
        .unwrap();
    let rows = units(&db, "r1").await.unwrap();
    complete_unit(&db, "r1", &rows[1].id, Some(("media-done", 900.0)))
        .await
        .unwrap();
    finish(
        &db,
        "r1",
        Finish {
            status: ChapterAudioStatus::Succeeded,
            error: None,
            detail: None,
            failed: None,
            product: Some(("media-final", 2100.0)),
            settled: None,
        },
    )
    .await
    .unwrap();
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
        .await
        .unwrap();
    assert_eq!(view.run.chapter_title, "第一章");
    assert!(
        view.run.final_media_id.is_none(),
        "missing file hides the id"
    );
    assert!(view.units[1].media_id.is_none());
    // 文件落盘后身份可见。
    std::fs::create_dir_all(state.run_dir("r1")).unwrap();
    std::fs::write(state.final_path("r1"), b"wav").unwrap();
    state.publish_media("media-final", state.final_path("r1"));
    let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
        .await
        .unwrap();
    assert_eq!(view.run.final_media_id.as_deref(), Some("media-final"));
    assert_eq!(view.run.final_duration_ms, Some(2100.0));
    std::fs::remove_file(state.final_path("r1")).unwrap();
    let view = status_view(&db, &state, &find(&db, "r1").await.unwrap())
        .await
        .unwrap();
    assert!(
        view.run.final_media_id.is_none(),
        "removed files are unavailable immediately"
    );
}

#[tokio::test]
async fn execution_position_is_explicit_and_revision_survives_resume() {
    let (_root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    let loading = set_stage(&db, "r1", ChapterAudioStatus::Running, "loading")
        .await
        .unwrap();
    assert_eq!(loading.current_index, None);
    let units = units(&db, "r1").await.unwrap();
    let done = complete_unit(&db, "r1", &units[3].id, Some(("m", 100.0)))
        .await
        .unwrap();
    let executing = begin_unit(&db, "r1", 1, "generating").await.unwrap();
    assert_eq!(executing.current_index, Some(1));
    assert!(executing.revision > done.revision);
    let cancelled = request_cancel(&db, "r1").await.unwrap();
    let late = begin_unit(&db, "r1", 2, "generating").await.unwrap();
    assert_eq!(late.current_index, Some(1));
    assert_eq!(late.revision, cancelled.revision);
    recover(&db, &ChapterAudioState::new(std::env::temp_dir()))
        .await
        .unwrap();
    let recovered = find(&db, "r1").await.unwrap();
    assert_eq!(recovered.current_index, None);
    assert!(recovered.revision > cancelled.revision);
    let resumed = resume(&db, "r1", SourceCheck::Fixture).await.unwrap();
    assert_eq!(resumed.current_index, None);
    assert!(resumed.revision > recovered.revision);
}

#[tokio::test]
async fn narration_has_its_own_run_and_resume_identity() {
    let (root, db) = db().await;
    let mut narration = plan(4);
    narration.version_id = None;
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE chapters SET end = 12 WHERE id = 'c'",
    ))
    .await
    .unwrap();
    insert(&db, "narration", "p", "c", &narration, SourceCheck::Fixture)
        .await
        .unwrap();
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    recover(&db, &state).await.unwrap();
    let row = find(&db, "narration").await.unwrap();
    let saved = units(&db, &row.id).await.unwrap();
    assert_eq!(row.status, "interrupted");
    assert!(resumable(&row, &narration, &saved));
    assert!(!resumable(&row, &plan(4), &saved));
    assert!(
        crate::chapter_audio::arrangement::valid(&db, &row)
            .await
            .unwrap()
    );

    for sql in [
        "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
        "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap();
    }
    insert(&db, "cast", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    for (mode, id) in [
        (ChapterAudioMode::Narrator, "narration"),
        (ChapterAudioMode::MultiRole, "cast"),
    ] {
        assert_eq!(
            latest_for_chapter(&db, "p", "c", Some(mode))
                .await
                .unwrap()
                .unwrap()
                .id,
            id,
        );
    }
    assert!(
        crate::chapter_audio::arrangement::valid(&db, &row)
            .await
            .unwrap()
    );
    narration.units[0].voice = "other-voice".into();
    assert!(!resumable(&row, &narration, &saved));
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE chapters SET end = 11 WHERE id = 'c'",
    ))
    .await
    .unwrap();
    assert!(
        !crate::chapter_audio::arrangement::valid(&db, &row)
            .await
            .unwrap()
    );
}

#[tokio::test]
async fn pauses_are_revisioned_idempotent_and_undoable_after_reopen() {
    use crate::chapter_audio::arrangement::{self, ChapterPauseEdit};
    let (root, db) = db().await;
    insert(&db, "r1", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "UPDATE chapters SET end = 12 WHERE id = 'c'",
    ))
    .await
    .unwrap();
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
    ))
    .await
    .unwrap();
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
    ))
    .await
    .unwrap();
    db.execute_raw(Statement::from_string(DbBackend::Sqlite, r#"INSERT INTO voice_bindings VALUES ('b','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#)).await.unwrap();
    let first = arrangement::edit(
        &db,
        "p",
        "r1",
        0,
        "op1",
        ChapterPauseEdit::Set {
            after_index: 1,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    assert_eq!(first.revision, 1);
    let replay = arrangement::edit(
        &db,
        "p",
        "r1",
        0,
        "op1",
        ChapterPauseEdit::Set {
            after_index: 1,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    assert_eq!(replay.revision, 1);
    assert!(
        arrangement::edit(&db, "other", "r1", 1, "bad", ChapterPauseEdit::Undo)
            .await
            .is_err()
    );
    assert!(
        arrangement::edit(&db, "p", "r1", 0, "conflict", ChapterPauseEdit::Undo)
            .await
            .is_err()
    );
    assert!(
        arrangement::edit(
            &db,
            "p",
            "r1",
            1,
            "invalid",
            ChapterPauseEdit::Set {
                after_index: 3,
                duration_ms: 500
            }
        )
        .await
        .is_err()
    );
    assert!(
        arrangement::edit(
            &db,
            "p",
            "r1",
            1,
            "invalid-time",
            ChapterPauseEdit::Set {
                after_index: 2,
                duration_ms: 501
            }
        )
        .await
        .is_err()
    );
    let second = arrangement::edit(
        &db,
        "p",
        "r1",
        1,
        "op2",
        ChapterPauseEdit::Move {
            after_index: 1,
            to_index: 2,
        },
    )
    .await
    .unwrap();
    assert_eq!(second.pauses[0].after_index, 2);
    db.close().await.unwrap();
    let reopened = crate::database::open(&root.path().join("test.sqlite3"))
        .await
        .unwrap();
    let undone = arrangement::edit(&reopened, "p", "r1", 2, "undo", ChapterPauseEdit::Undo)
        .await
        .unwrap();
    assert_eq!(undone.revision, 3);
    assert_eq!(undone.pauses[0].after_index, 1);
    assert!(!undone.can_undo);
    let removed = arrangement::edit(
        &reopened,
        "p",
        "r1",
        3,
        "remove",
        ChapterPauseEdit::Set {
            after_index: 1,
            duration_ms: 0,
        },
    )
    .await
    .unwrap();
    assert!(removed.pauses.is_empty());
    arrangement::edit(
        &reopened,
        "p",
        "r1",
        4,
        "add-again",
        ChapterPauseEdit::Set {
            after_index: 1,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    arrangement::edit(
        &reopened,
        "p",
        "r1",
        5,
        "add-other",
        ChapterPauseEdit::Set {
            after_index: 2,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    assert!(
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            6,
            "occupied",
            ChapterPauseEdit::Move {
                after_index: 1,
                to_index: 2
            }
        )
        .await
        .is_err()
    );
    let current_units = units(&reopened, "r1").await.unwrap();
    let (edited, completed) = tokio::join!(
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            6,
            "concurrent",
            ChapterPauseEdit::Set {
                after_index: 1,
                duration_ms: 600
            }
        ),
        complete_unit(
            &reopened,
            "r1",
            &current_units[1].id,
            Some(("parallel-media", 100.0))
        )
    );
    assert_eq!(edited.unwrap().revision, 7);
    assert_eq!(completed.unwrap().completed_units, 1);
    // A changed chapter boundary invalidates the frozen arrangement without deleting its units.
    let before_boundary = units(&reopened, "r1").await.unwrap();
    reopened
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 9 WHERE id = 'c'",
        ))
        .await
        .unwrap();
    assert!(
        arrangement::read(&reopened, &find(&reopened, "r1").await.unwrap())
            .await
            .unwrap()
            .stale
    );
    let after_boundary = units(&reopened, "r1").await.unwrap();
    assert!(
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            7,
            "boundary-stale-edit",
            ChapterPauseEdit::Undo
        )
        .await
        .is_err()
    );
    assert_eq!(
        before_boundary
            .iter()
            .map(|unit| &unit.id)
            .collect::<Vec<_>>(),
        after_boundary
            .iter()
            .map(|unit| &unit.id)
            .collect::<Vec<_>>()
    );
    assert_eq!(before_boundary[1].media_id, after_boundary[1].media_id);
    reopened
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE chapters SET end = 12 WHERE id = 'c'",
        ))
        .await
        .unwrap();
    reopened
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = json_set(content, '$.voice.voice', 'zf_002')",
        ))
        .await
        .unwrap();
    assert!(
        arrangement::read(&reopened, &find(&reopened, "r1").await.unwrap())
            .await
            .unwrap()
            .stale
    );
    assert!(
        arrangement::edit(
            &reopened,
            "p",
            "r1",
            6,
            "stale-edit",
            ChapterPauseEdit::Undo
        )
        .await
        .is_err()
    );
    insert(&reopened, "r2", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap_err();
    // 一个新任务即使范围相同也不隐式继承旧停顿。
    let mut other = find(&reopened, "r1").await.unwrap();
    other.id = "not-saved".into();
    assert!(
        arrangement::read(&reopened, &other)
            .await
            .unwrap()
            .pauses
            .is_empty()
    );
}

#[tokio::test]
async fn playback_stops_at_gaps_and_summaries_are_bounded() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("audio"));
    let mut playback_plan = plan(4);
    playback_plan.units[0].config = Some(UnitConfig::fixture());
    insert(&db, "r1", "p", "c", &playback_plan, SourceCheck::Fixture)
        .await
        .unwrap();
    std::fs::create_dir_all(state.run_dir("r1")).unwrap();
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 24000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let rows = units(&db, "r1").await.unwrap();
    for index in [1, 3] {
        let path = state.unit_path("r1", index);
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for _ in 0..2400 {
            writer.write_sample(123i16).unwrap();
        }
        writer.finalize().unwrap();
        let media = format!("{index:032x}");
        state.publish_media(&media, path);
        complete_unit(&db, "r1", &rows[index as usize].id, Some((&media, 100.0)))
            .await
            .unwrap();
    }
    let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 1, false)
        .await
        .unwrap();
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.gap_index, Some(2));
    assert!(!result.chapter_clock);
    let first_path = state.unit_path("r1", 0);
    std::fs::copy(state.unit_path("r1", 1), &first_path).unwrap();
    let first_media = format!("{:032x}", 0);
    assert!(state.publish_media(&first_media, first_path));
    complete_unit(&db, "r1", &rows[0].id, Some((&first_media, 100.0)))
        .await
        .unwrap();
    let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 1, false)
        .await
        .unwrap();
    assert!(result.chapter_clock);
    assert_eq!(
        result
            .entries
            .iter()
            .map(|e| e.unit_index)
            .collect::<Vec<_>>(),
        vec![0, 1]
    );
    assert_eq!(result.gap_index, Some(2));
    std::fs::write(state.unit_path("r1", 1), b"broken wav header").unwrap();
    let result = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 0, false)
        .await
        .unwrap();
    assert_eq!(result.entries.len(), 1);
    assert_eq!(result.gap_index, Some(1));
    let clip = crate::chapter_audio::playback::prepare(&db, &state, "p", "r1", 0, true)
        .await
        .unwrap();
    assert_eq!(clip.entries.len(), 1);
    assert_eq!(clip.gap_index, None);
    assert!(
        crate::chapter_audio::playback::prepare(&db, &state, "other", "r1", 0, false)
            .await
            .is_err()
    );
    let text = "山风月色星河夜色";
    let digest = crate::project::hash(text.as_bytes());
    std::fs::write(root.path().join(format!("{digest}.txt")), text).unwrap();
    let summaries =
        crate::chapter_audio::playback::summaries(root.path(), &digest, rows.clone(), 1, 2)
            .unwrap();
    assert_eq!(summaries.len(), 2);
    assert_eq!(summaries[0].1, "风");
    assert!(crate::chapter_audio::playback::summaries(root.path(), &digest, rows, 0, 129).is_err());
}
