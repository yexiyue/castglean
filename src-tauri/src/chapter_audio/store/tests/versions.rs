use super::*;

#[tokio::test]
async fn export_checks_the_recording_and_pause_revision_again_after_the_picker() {
    use crate::chapter_audio::{
        arrangement::{self, ChapterPauseEdit},
        export::confirm_selection,
    };
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    let selected = generated(&db, &state, "base").await;
    confirm_selection(&db, &selected, 0).await.unwrap();
    arrangement::edit(
        &db,
        "p",
        "base",
        0,
        "pause-during-save",
        ChapterPauseEdit::Set {
            after_index: 1,
            duration_ms: 500,
        },
    )
    .await
    .unwrap();
    assert_eq!(
        confirm_selection(&db, &selected, 0).await,
        Err(ChapterAudioError::Conflict)
    );
    let current = find(&db, "base").await.unwrap();
    confirm_selection(&db, &current, 1).await.unwrap();
    db.execute_unprepared("UPDATE chapter_audio_runs SET adoption='none' WHERE id='base'")
        .await
        .unwrap();
    assert_eq!(
        confirm_selection(&db, &current, 1).await,
        Err(ChapterAudioError::Conflict)
    );
}

#[tokio::test]
async fn derived_runs_inherit_identical_units_and_only_redo_changed_ones() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    let base = generated(&db, &state, "base").await;
    assert_eq!(base.adoption, "adopted", "a finished chapter is adopted");
    let base_units = units(&db, "base").await.unwrap();

    // 只改第 2 个单元的声音：其余单元沿用，只有它需要重做。
    let mut changed = plan(4);
    changed.units[2].voice = "zf_002".into();
    changed.units[2].target = BindingTarget::Character {
        character_id: "speaker".into(),
    }
    .into();
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        r#"INSERT INTO voice_bindings VALUES ('speaker-binding','p','character','speaker',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_002"},"origin":null,"updatedAt":"1"}')"#,
    ))
    .await
    .unwrap();
    let mut other_engine = plan(4);
    let engine = &mut other_engine.units[2].config.as_mut().unwrap().engine;
    engine.backend = "moss".into();
    engine.model = "nano-candle".into();
    let same_name = redo_scope(&base, &base_units, &other_engine, has_audio_in(&state));
    assert_eq!(same_name.redo_indexes(), vec![2]);
    assert_eq!(same_name.summary().inheritable_units, 2);
    let scope = redo_scope(&base, &base_units, &changed, has_audio_in(&state));
    assert_eq!(scope.summary().inheritable_units, 2);
    assert_eq!(scope.summary().redo_indexes, vec![2]);
    let derived = derive(
        &db,
        &state,
        Derivation {
            run_id: "redo",
            project_id: "p",
            chapter_id: "c",
            plan: &changed,
            parent: &base,
            kind: ChapterAudioKind::Redo,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    assert_eq!(derived.parent_run_id.as_deref(), Some("base"));
    assert_eq!(derived.kind, "redo");
    assert_eq!(derived.inherited_units, 2);
    assert_eq!(
        derived.completed_units, 2,
        "inherited audio counts as settled"
    );
    assert_eq!(derived.adoption, "none");
    let rows = units(&db, "redo").await.unwrap();
    let statuses: Vec<_> = rows.iter().map(|row| row.status.as_str()).collect();
    assert_eq!(statuses, ["empty", "done", "pending", "done"]);
    // 沿用单元有自己的产物身份，文件在派生目录内且内容与来源一致。
    for index in [1usize, 3] {
        let media = rows[index].media_id.clone().unwrap();
        assert_ne!(Some(&media), base_units[index].media_id.as_ref());
        let path = state.media_path(&media).unwrap();
        assert_eq!(path, state.unit_path("redo", index as u32));
        assert_eq!(
            std::fs::read(&path).unwrap(),
            std::fs::read(state.unit_path("base", index as u32)).unwrap()
        );
    }
    assert_eq!(rows[2].media_id, None);
    // 来源任务、其采用状态与产物不变。
    assert_eq!(find(&db, "base").await.unwrap(), base);
    assert_eq!(units(&db, "base").await.unwrap(), base_units);

    let done = generated(&db, &state, "redo").await;
    assert_eq!(done.adoption, "adopted", "a finished redo is adopted");
    assert_eq!(
        find(&db, "base").await.unwrap().adoption,
        "none",
        "the previous version yields"
    );

    // 新进程的启动恢复从数据库重建沿用单元的产物登记。
    let restarted = ChapterAudioState::new(root.path().join("audio"));
    recover(&db, &restarted).await.unwrap();
    let view = status_view(&db, &restarted, &done).await.unwrap();
    assert_eq!(view.run.kind, ChapterAudioKind::Redo);
    assert_eq!(view.run.inherited_units, 2);
    for (index, unit) in view.units.iter().enumerate() {
        assert_eq!(
            unit.media_id.is_some(),
            index != 0,
            "every audible unit stays playable after restart ({index})"
        );
    }
    assert!(
        complete(&db, &restarted, &done).await.unwrap(),
        "the adopted version resolves as the current version"
    );
}

#[tokio::test]
async fn result_frozen_before_a_binding_change_does_not_replace_the_adopted_version() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    assert_eq!(generated(&db, &state, "base").await.adoption, "adopted");

    insert(&db, "stale", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "DELETE FROM voice_bindings WHERE id = 'b'",
    ))
    .await
    .unwrap();

    let result = generated(&db, &state, "stale").await;
    assert_eq!(result.status, "succeeded");
    assert_eq!(result.adoption, "none");
    assert_eq!(find(&db, "base").await.unwrap().adoption, "adopted");
    assert!(complete(&db, &state, &result).await.unwrap());
}

#[tokio::test]
async fn units_without_readable_audio_or_with_other_inputs_are_redone() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    let plan = plan(4);
    insert(&db, "base", "p", "c", &plan, SourceCheck::Fixture)
        .await
        .unwrap();
    let base = generated(&db, &state, "base").await;
    let base_units = units(&db, "base").await.unwrap();
    assert!(plan_matches(&base, &plan, &base_units));
    assert!(base_units[0].config.is_none());
    let mut damaged = base_units.clone();
    damaged[2].config = None;
    assert!(!plan_matches(&base, &plan, &damaged));
    assert_eq!(
        redo_scope(&base, &damaged, &plan, has_audio_in(&state)).redo_indexes(),
        [2]
    );
    for unit in &mut damaged {
        unit.config = None;
    }
    assert_eq!(
        redo_scope(&base, &damaged, &plan, has_audio_in(&state)).redo_indexes(),
        [1, 2, 3]
    );
    let mut other_mode = base.clone();
    other_mode.mode = "narrator".into();
    assert!(!plan_matches(&other_mode, &plan, &base_units));
    assert_eq!(
        redo_scope(&other_mode, &base_units, &plan, has_audio_in(&state)).redo_indexes(),
        [1, 2, 3]
    );
    // 产物文件已不存在的单元不沿用，回到重做。
    std::fs::remove_file(state.unit_path("base", 1)).unwrap();
    let scope = redo_scope(&base, &base_units, &plan, has_audio_in(&state));
    assert_eq!(scope.summary().inheritable_units, 2);
    assert_eq!(scope.summary().redo_indexes, vec![1]);
    let derived = derive(
        &db,
        &state,
        Derivation {
            run_id: "redo",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &base,
            kind: ChapterAudioKind::Redo,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    assert_eq!(derived.inherited_units, 2);
    assert_eq!(
        units(&db, "redo").await.unwrap()[1].status,
        "pending",
        "the unit with the missing file is synthesized again"
    );
}

#[tokio::test]
async fn retake_rechecks_adoption_after_staging_audio() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    let plan = plan(4);
    insert(&db, "v1", "p", "c", &plan, SourceCheck::Fixture)
        .await
        .unwrap();
    let first = generated(&db, &state, "v1").await;
    let units = units(&db, "v1").await.unwrap();
    let scope = retake_scope(&units, &[2]).unwrap();
    insert(&db, "v2", "p", "c", &plan, SourceCheck::Fixture)
        .await
        .unwrap();
    let second = generated(&db, &state, "v2").await;
    assert_eq!(second.adoption, "adopted");
    let result = derive(
        &db,
        &state,
        Derivation {
            run_id: "stale-take",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &first,
            kind: ChapterAudioKind::Retake,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await;
    assert_eq!(result.unwrap_err(), ChapterAudioError::Conflict);
    assert!(!state.run_dir("stale-take").exists());
    assert!(!any_active(&db).await.unwrap());
    assert!(state.unit_path("v1", 1).exists());
}

#[tokio::test]
async fn retakes_wait_for_an_explicit_decision() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    insert(&db, "v1", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    let first = generated(&db, &state, "v1").await;
    let first_units = units(&db, "v1").await.unwrap();
    for invalid in [&[][..], &[0u32][..], &[9u32][..]] {
        assert_eq!(
            retake_scope(&first_units, invalid).unwrap_err(),
            ChapterAudioError::InvalidData
        );
    }
    let scope = retake_scope(&first_units, &[2, 2]).unwrap();
    assert_eq!(scope.redo_indexes(), vec![2]);
    derive(
        &db,
        &state,
        Derivation {
            run_id: "take",
            project_id: "p",
            chapter_id: "c",
            plan: &plan(4),
            parent: &first,
            kind: ChapterAudioKind::Retake,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    // 未完成的重录版本不能被采用，也不能导出。
    let unfinished = find(&db, "take").await.unwrap();
    assert_eq!(
        decide(
            &db,
            &state,
            "p",
            "take",
            "early",
            Decision::Adopt { sources: None }
        )
        .await
        .unwrap_err(),
        ChapterAudioError::Conflict
    );
    assert_eq!(
        crate::chapter_audio::export::require_adopted(&unfinished).unwrap_err(),
        ChapterAudioError::Conflict
    );

    let done = generated(&db, &state, "take").await;
    assert_eq!(done.kind, "retake");
    assert_eq!(done.adoption, "pending", "a retake waits for the user");
    let multi = ChapterAudioMode::MultiRole;
    assert_eq!(
        latest_playable(&db, &state, "p", "c", Some(multi))
            .await
            .unwrap()
            .unwrap()
            .id,
        "v1",
        "the current version stays playable"
    );
    assert_eq!(
        latest_for_chapter(&db, "p", "c", None)
            .await
            .unwrap()
            .unwrap()
            .id,
        "take",
        "the pending retake is the chapter status"
    );
    assert_eq!(
        crate::chapter_audio::export::require_adopted(&done).unwrap_err(),
        ChapterAudioError::Conflict,
        "a pending version cannot be exported"
    );
    // 放弃只作用于待采用版本；重放不重复提交，同一操作换内容冲突。
    assert_eq!(
        decide(&db, &state, "p", "v1", "not-pending", Decision::Reject)
            .await
            .unwrap_err(),
        ChapterAudioError::Conflict
    );
    assert_eq!(
        decide(&db, &state, "p", "take", "op-reject", Decision::Reject)
            .await
            .unwrap()
            .adoption,
        "rejected"
    );
    decide(&db, &state, "p", "take", "op-reject", Decision::Reject)
        .await
        .unwrap();
    assert_eq!(
        decide(
            &db,
            &state,
            "p",
            "take",
            "op-reject",
            Decision::Adopt { sources: None }
        )
        .await
        .unwrap_err(),
        ChapterAudioError::Conflict
    );
    assert_eq!(
        latest_for_chapter(&db, "p", "c", None)
            .await
            .unwrap()
            .unwrap()
            .id,
        "v1",
        "a rejected version is not the chapter status"
    );
    assert_eq!(versions(&db, "p", "c", multi).await.unwrap().len(), 1);

    // 再次重录并采用：先前的当前版本让位。
    let scope = retake_scope(&first_units, &[3]).unwrap();
    derive(
        &db,
        &state,
        Derivation {
            run_id: "take2",
            project_id: "p",
            chapter_id: "c",
            plan: &plan(4),
            parent: &first,
            kind: ChapterAudioKind::Retake,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    let second = generated(&db, &state, "take2").await;
    assert_eq!(second.adoption, "pending");
    db.execute_unprepared(
        "CREATE TRIGGER fail_tts_feedback BEFORE INSERT ON tts_feedback
            BEGIN SELECT RAISE(ABORT, 'feedback write fault'); END",
    )
    .await
    .unwrap();
    assert_eq!(
        decide(
            &db,
            &state,
            "p",
            "take2",
            "op-adopt",
            Decision::Adopt { sources: None }
        )
        .await
        .unwrap_err(),
        ChapterAudioError::WriteFailed
    );
    assert_eq!(find(&db, "take2").await.unwrap().adoption, "pending");
    assert_eq!(find(&db, "v1").await.unwrap().adoption, "adopted");
    db.execute_unprepared("DROP TRIGGER fail_tts_feedback")
        .await
        .unwrap();

    assert_eq!(
        decide(
            &db,
            &state,
            "p",
            "take2",
            "op-adopt",
            Decision::Adopt { sources: None }
        )
        .await
        .unwrap()
        .adoption,
        "adopted"
    );
    decide(
        &db,
        &state,
        "p",
        "take2",
        "op-adopt",
        Decision::Adopt { sources: None },
    )
    .await
    .unwrap();
    assert_eq!(
        decide(&db, &state, "p", "take2", "op-adopt", Decision::Reject)
            .await
            .unwrap_err(),
        ChapterAudioError::Conflict
    );
    assert_eq!(find(&db, "v1").await.unwrap().adoption, "none");
    let feedback = db
        .query_one_raw(Statement::from_string(
            DbBackend::Sqlite,
            "SELECT artifact, adopted FROM tts_feedback",
        ))
        .await
        .unwrap()
        .unwrap();
    let unit = &units(&db, "take2").await.unwrap()[3];
    assert_eq!(
        feedback.try_get::<String>("", "artifact").unwrap(),
        format!("retake:{}", unit.id)
    );
    assert!(feedback.try_get::<bool>("", "adopted").unwrap());
    let adopted = find(&db, "take2").await.unwrap();
    assert!(crate::chapter_audio::export::require_adopted(&adopted).is_ok());
    assert_eq!(
        crate::chapter_audio::export::require_adopted(&find(&db, "v1").await.unwrap()).unwrap_err(),
        ChapterAudioError::Conflict,
        "a superseded version cannot be exported"
    );
    // 产物缺失的版本不能被采用。
    std::fs::remove_file(state.unit_path("v1", 3)).unwrap();
    assert_eq!(
        decide(
            &db,
            &state,
            "p",
            "v1",
            "readopt-missing",
            Decision::Adopt { sources: None }
        )
        .await
        .unwrap_err(),
        ChapterAudioError::Conflict
    );

    // 重新采用先前的版本：较新的版本让位，章节状态与当前版本都回到它。
    std::fs::copy(state.unit_path("take2", 3), state.unit_path("v1", 3)).unwrap();
    decide(
        &db,
        &state,
        "p",
        "v1",
        "readopt",
        Decision::Adopt { sources: None },
    )
    .await
    .unwrap();
    assert_eq!(find(&db, "take2").await.unwrap().adoption, "none");
    for current in [
        latest_for_chapter(&db, "p", "c", None)
            .await
            .unwrap()
            .unwrap(),
        latest_playable(&db, &state, "p", "c", None)
            .await
            .unwrap()
            .unwrap(),
    ] {
        assert_eq!(current.id, "v1");
        assert_eq!(current.adoption, "adopted");
    }
}

#[tokio::test]
async fn derived_runs_inherit_pauses_that_still_anchor_to_a_boundary() {
    use crate::chapter_audio::arrangement::{self, ChapterPauseEdit};
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 15).await;
    insert(&db, "base", "p", "c", &plan(5), SourceCheck::Fixture)
        .await
        .unwrap();
    let base = generated(&db, &state, "base").await;
    for (operation, expected, after_index, duration_ms) in
        [("pause-1", 0, 1u32, 500u32), ("pause-2", 1, 3u32, 300u32)]
    {
        arrangement::edit(
            &db,
            "p",
            "base",
            expected,
            operation,
            ChapterPauseEdit::Set {
                after_index,
                duration_ms,
            },
        )
        .await
        .unwrap();
    }

    // 新计划把第 1、2 个单元并为 3–9 的一个单元，并在 15–18 新增一个单元：
    // 锚定在字节 6 的停顿失去边界，锚定在字节 12 的停顿映射到新的第 2 个单元。
    let spoken = |segment_id: &str, start: u32, end: u32| PlannedUnit {
        segment_id: segment_id.into(),
        range: ByteRange { start, end },
        line: 0,
        target: BindingTarget::Narrator.into(),
        voice: "zf_001".into(),
        config: Some(UnitConfig::fixture()),
    };
    let merged = Plan {
        units: vec![
            PlannedUnit {
                config: None,
                ..spoken("s0", 0, 3)
            },
            spoken("s1", 3, 9),
            spoken("s2", 9, 12),
            spoken("s3", 12, 15),
            spoken("s4", 15, 18),
        ],
        ..plan(5)
    };
    let source_units = units(&db, "base").await.unwrap();
    let scope = redo_scope(&base, &source_units, &merged, has_audio_in(&state));
    assert_eq!(
        scope.summary().redo_indexes,
        vec![1, 4],
        "a merged range and a new range are synthesized"
    );
    let derived = derive(
        &db,
        &state,
        Derivation {
            run_id: "redo",
            project_id: "p",
            chapter_id: "c",
            plan: &merged,
            parent: &base,
            kind: ChapterAudioKind::Redo,
            source_check: SourceCheck::Fixture,
        },
        &scope,
    )
    .await
    .unwrap();
    assert_eq!(derived.dropped_pauses, 1);
    let inherited = arrangement::read(&db, &derived).await.unwrap();
    assert_eq!(inherited.revision, 1);
    assert!(!inherited.can_undo, "inherited pauses are not a user edit");
    assert_eq!(
        inherited.pauses,
        vec![arrangement::Pause {
            after_index: 2,
            duration_ms: 300,
        }]
    );
    let source = arrangement::read(&db, &base).await.unwrap();
    assert_eq!(source.revision, 2);
    assert_eq!(
        source.pauses.len(),
        2,
        "the source arrangement is unchanged"
    );
}

#[tokio::test]
async fn redo_preview_is_read_only_and_only_reports_compatible_sources() {
    let (root, db) = db().await;
    let audio = root.path().join("audio");
    let state = audio_state(&root);
    insert(&db, "base", "p", "c", &plan(4), SourceCheck::Fixture)
        .await
        .unwrap();
    generated(&db, &state, "base").await;
    let mut changed = plan(4);
    changed.units[2].voice = "zf_002".into();

    let summary = redo_preview(&db, &state, &changed, "p", "c", "base")
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            summary.inheritable_units,
            summary.redo_units,
            summary.redo_indexes
        ),
        (2, 1, vec![2])
    );
    // 来源不存在、不属于本章或执行配置与当前计划不同：不报告范围，也不报错。
    assert_eq!(
        redo_preview(&db, &state, &changed, "p", "c", "missing")
            .await
            .unwrap(),
        None
    );
    assert_eq!(
        redo_preview(&db, &state, &changed, "p", "other", "base")
            .await
            .unwrap(),
        None
    );
    let mut other_model = changed.clone();
    for config in other_model
        .units
        .iter_mut()
        .filter_map(|unit| unit.config.as_mut())
    {
        config.engine.model = "other-model".into();
    }
    assert_eq!(
        redo_preview(&db, &state, &other_model, "p", "c", "base")
            .await
            .unwrap()
            .unwrap()
            .redo_indexes,
        vec![1, 2, 3]
    );
    // 预检只读：没有新任务，也没有为沿用准备任何副本。
    assert_eq!(run::Entity::find().count(&db).await.unwrap(), 1);
    let mut entries = std::fs::read_dir(&audio)
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect::<Vec<_>>();
    entries.sort();
    assert_eq!(entries, vec![std::ffi::OsString::from("base")]);
}

#[tokio::test]
async fn clone_snapshot_survives_reload_and_invalidates_only_changed_audio() {
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    let mut original = plan(4);
    let content = serde_json::json!({
        "formatVersion":3,
        "voice":{"kind":"library","id":"voice-a"},
        "cloneRoute":{"backend":"qwen","model":"1.7b-base","revision":"test-model:test-text","fingerprint":"a".repeat(64)},
        "origin":null,"updatedAt":"1"
    });
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "INSERT INTO voice_bindings VALUES ('binding','p','character','speaker',1,?)",
        [content.to_string().into()],
    ))
    .await
    .unwrap();
    original.units[2].target = BindingTarget::Character {
        character_id: "speaker".into(),
    }
    .into();
    original.units[2].voice = "voice-a".into();
    let config = original.units[2].config.as_mut().unwrap();
    config.engine.backend = "qwen".into();
    config.engine.model = "1.7b-base".into();
    config.reference = Some(plan::Reference {
        binding_id: "binding".into(),
        binding_revision: 1,
        id: "voice-a".into(),
        fingerprint: "a".repeat(64),
    });
    insert(&db, "base", "p", "c", &original, SourceCheck::Fixture)
        .await
        .unwrap();
    let row = generated(&db, &state, "base").await;
    assert_eq!(row.adoption, "adopted");
    let status = status_view(&db, &state, &row).await.unwrap();
    assert!(status.units[0].voice.is_none());
    assert_eq!(
        serde_json::to_value(&status.units[1].voice).unwrap(),
        serde_json::json!({
            "kind":"preset", "backend":"kokoro", "model":"1.1-zh-g2pw", "voice":"zf_001"
        })
    );
    assert_eq!(
        serde_json::to_value(&status.units[2].voice).unwrap(),
        serde_json::json!({"kind":"library","id":"voice-a"})
    );
    db.execute_unprepared("UPDATE voice_bindings SET revision=2 WHERE id='binding'")
        .await
        .unwrap();
    assert!(
        !crate::chapter_audio::arrangement::valid(&db, &row)
            .await
            .unwrap()
    );
    let saved = units(&db, "base").await.unwrap();
    assert!(plan_matches(&row, &original, &saved));
    assert!(crate::chapter_audio::reuse::listening_matches(
        &row, &original, &saved
    ));
    for change in 0..3 {
        let mut changed = original.clone();
        let config = changed.units[2].config.as_mut().unwrap();
        match change {
            0 => config.reference.as_mut().unwrap().fingerprint = "b".repeat(64),
            1 => config.engine.text_semantics.push_str("-updated"),
            _ => config.reference = None,
        }
        assert!(!plan_matches(&row, &changed, &saved));
        assert!(!crate::chapter_audio::reuse::listening_matches(
            &row, &changed, &saved
        ));
        assert_eq!(
            redo_scope(&row, &saved, &changed, has_audio_in(&state)).redo_indexes(),
            &[2]
        );
    }
    assert!(complete_units(&state, &saved));
}

#[tokio::test]
async fn adopted_clone_keeps_multiple_fingerprints_without_reopening_the_library() {
    use crate::voices::versions::{FrozenVersions, ReferenceMapping};
    let (root, db) = db().await;
    let state = audio_state(&root);
    current_plan(&db, 12).await;
    let mut original = plan(4);
    let versions = FrozenVersions {
        revision: 2,
        default_version: "b".repeat(64),
        mappings: vec![ReferenceMapping {
            cue: crate::chapter_audio::NarrationCue::Anger,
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
    for (unit, fingerprint) in original.units[1..].iter_mut().zip(["b", "c", "b"]) {
        unit.target = BindingTarget::Character {
            character_id: "speaker".into(),
        }
        .into();
        unit.voice = "voice-a".into();
        let config = unit.config.as_mut().unwrap();
        config.engine.backend = "qwen".into();
        config.engine.model = "1.7b-base".into();
        config.reference = Some(plan::Reference {
            binding_id: "binding".into(),
            binding_revision: 1,
            id: "voice-a".into(),
            fingerprint: fingerprint.repeat(64),
        });
    }
    insert(&db, "mapped", "p", "c", &original, SourceCheck::Fixture)
        .await
        .unwrap();
    let row = generated(&db, &state, "mapped").await;
    assert_eq!(row.adoption, "adopted");
    assert!(
        crate::chapter_audio::arrangement::valid(&db, &row)
            .await
            .unwrap()
    );
    let saved = units(&db, "mapped").await.unwrap();
    assert!(plan_matches(&row, &original, &saved));
    let mut changed = original.clone();
    changed.units[2]
        .config
        .as_mut()
        .unwrap()
        .reference
        .as_mut()
        .unwrap()
        .fingerprint = versions.default_version;
    assert_eq!(
        redo_scope(&row, &saved, &changed, has_audio_in(&state)).redo_indexes(),
        &[2]
    );
    assert!(complete_units(&state, &saved));
}
