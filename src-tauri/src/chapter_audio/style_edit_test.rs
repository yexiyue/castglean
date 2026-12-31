use super::*;
use crate::chapter_audio::{
    plan::{EngineConfig, Plan, PlannedUnit, UnitConfig},
    style::NarrationStyle,
};
use crate::engine::InferenceDevice;
use crate::voice_binding::BindingTarget;
use sea_orm::{ActiveModelTrait, ConnectionTrait, DbBackend, Set, Statement};

async fn text_fixture(text: &str) -> (tempfile::TempDir, DatabaseConnection, SourceBinding) {
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let source = &mut project.document.project.sources[0];
    source.text = text.into();
    source.raw_sha256 = crate::project::hash(source.text.as_bytes());
    source.sha256 = source.raw_sha256.clone();
    crate::project::publish_source(root.path(), source, source.text.as_bytes()).unwrap();
    project.document.project.chapters[0].end = source.text.len() as u32;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let binding = crate::chapter_analysis::analysis_binding(&db, "project", "chapter")
        .await
        .unwrap();
    (root, db, binding)
}

fn unit_with(
    index: u32,
    start: u32,
    end: u32,
    backend: &str,
    model: &str,
    voice: &str,
    style: NarrationStyle,
) -> PlannedUnit {
    PlannedUnit {
        segment_id: format!("seg-{index}"),
        range: ByteRange { start, end },
        line: index,
        target: BindingTarget::Narrator.into(),
        voice: voice.into(),
        config: Some(UnitConfig {
            report: None,
            narration: None,
            reference: None,
            engine: EngineConfig {
                backend: backend.into(),
                model: model.into(),
                device: InferenceDevice::Cpu,
                text_semantics: "test".into(),
            },
            style,
        }),
    }
}

#[tokio::test]
async fn resolve_targets_handles_cr_crlf_lines_and_segment_ids() {
    let text = "第一行\r\n第二行\r第三行";
    let (root, db, binding) = text_fixture(text).await;

    let resolved_narrator = resolve_targets(
        &db,
        root.path(),
        "project",
        "chapter",
        false,
        &[
            (StyleTargetSpec::Line(1), Some(NarrationCue::Joy)),
            (StyleTargetSpec::Line(2), Some(NarrationCue::Sadness)),
            (
                StyleTargetSpec::Range(ByteRange {
                    start: 0,
                    end: "第一行".len() as u32,
                }),
                None,
            ),
        ],
    )
    .await
    .unwrap();
    assert_eq!(resolved_narrator.len(), 3);
    assert_eq!(resolved_narrator[0].1, Some(NarrationCue::Joy));
    assert_eq!(resolved_narrator[1].1, Some(NarrationCue::Sadness));
    assert_eq!(resolved_narrator[2].1, None);
    assert!(
        text[resolved_narrator[0].0.start as usize..resolved_narrator[0].0.end as usize]
            .contains("第二行")
    );
    assert!(
        text[resolved_narrator[1].0.start as usize..resolved_narrator[1].0.end as usize]
            .contains("第三行")
    );

    let line1_start = text.find("第二行").unwrap() as u32;
    let line1_end = (line1_start as usize + "第二行".len()) as u32;
    let content = serde_json::json!({
        "formatVersion": 1,
        "id": "v1",
        "parentId": null,
        "runId": null,
        "dependencies": {
            "source": binding,
            "analysisRevision": 1,
            "humanRevision": 0,
            "characters": [],
            "contexts": []
        },
        "segments": [
            {
                "id": "seg-1",
                "range": { "start": 0, "end": line1_start },
                "kind": "narration",
                "attribution": { "state": "narrator" },
                "review": "confirmed",
                "evidence": [],
                "reason": ""
            },
            {
                "id": "seg-2",
                "range": { "start": line1_start, "end": line1_end },
                "kind": "speech",
                "attribution": { "state": "narrator" },
                "review": "confirmed",
                "evidence": [],
                "reason": ""
            },
            {
                "id": "seg-3",
                "range": { "start": line1_end, "end": binding.end },
                "kind": "narration",
                "attribution": { "state": "narrator" },
                "review": "confirmed",
                "evidence": [],
                "reason": ""
            }
        ],
        "protections": []
    });
    crate::database::entity::analysis_version::ActiveModel {
        id: Set("v1".into()),
        project_id: Set("project".into()),
        chapter_id: Set("chapter".into()),
        run_id: Set(None),
        content: Set(content),
        created_at: Set("1".into()),
    }
    .insert(&db)
    .await
    .unwrap();
    crate::database::entity::analysis_state::ActiveModel {
        id: Set("chapter".into()),
        project_id: Set("project".into()),
        current_version_id: Set("v1".into()),
        revision: Set(1),
        human_revision: Set(0),
        last_edit_id: Set(None),
    }
    .insert(&db)
    .await
    .unwrap();

    let by_segment = resolve_targets(
        &db,
        root.path(),
        "project",
        "chapter",
        true,
        &[(
            StyleTargetSpec::SegmentId("seg-2".into()),
            Some(NarrationCue::Anger),
        )],
    )
    .await
    .unwrap();
    assert_eq!(
        by_segment,
        vec![(
            ByteRange {
                start: line1_start,
                end: line1_end,
            },
            Some(NarrationCue::Anger),
        )]
    );
}

#[test]
fn unsupported_voices_only_warn_on_explicit_cues_not_auto_clear() {
    let plan = Plan {
        version_id: None,
        source_id: "source".into(),
        source_sha256: "sha".into(),
        units: vec![
            unit_with(
                0,
                0,
                12,
                "kokoro",
                "1.1-zh-g2pw",
                "zf_001",
                NarrationStyle::Off {},
            ),
            unit_with(
                1,
                12,
                24,
                "qwen",
                "1.7b-customvoice",
                "uncle_fu",
                NarrationStyle::explicit(NarrationCue::Anger),
            ),
        ],
    };
    let kokoro_range = ByteRange { start: 0, end: 12 };
    let qwen_range = ByteRange { start: 12, end: 24 };

    assert_eq!(
        unsupported_voices_for_edits(
            &plan,
            &[],
            &[(kokoro_range.clone(), Some(NarrationCue::Joy))]
        ),
        vec!["kokoro/1.1-zh-g2pw (zf_001)".to_string()]
    );
    assert!(unsupported_voices_for_edits(&plan, &[], &[(kokoro_range, None)]).is_empty());
    assert!(
        unsupported_voices_for_edits(&plan, &[], &[(qwen_range, Some(NarrationCue::Anger))])
            .is_empty()
    );
}

#[tokio::test]
async fn redo_scope_only_redoes_units_with_changed_explicit_style() {
    let text = "第一段内容。\n第二段内容。";
    let split = text.find('\n').unwrap() as u32 + 1;
    let (root, db, binding) = text_fixture(text).await;
    let state = ChapterAudioState::open(root.path().join("audio")).unwrap();

    let initial_plan = Plan {
        version_id: None,
        source_id: binding.source_id.clone(),
        source_sha256: binding.sha256.clone(),
        units: vec![
            unit_with(
                0,
                0,
                split,
                "qwen",
                "1.7b-customvoice",
                "uncle_fu",
                NarrationStyle::joyful(),
            ),
            unit_with(
                1,
                split,
                binding.end,
                "qwen",
                "1.7b-customvoice",
                "uncle_fu",
                NarrationStyle::joyful(),
            ),
        ],
    };
    let run = store::insert(
        &db,
        "run-1",
        "project",
        "chapter",
        &initial_plan,
        store::SourceCheck::Current,
    )
    .await
    .unwrap();
    let silence = talechime::Pcm {
        sample_rate: 24_000,
        channels: 1,
        samples: vec![0.0; 240],
    };
    for index in 0..2u32 {
        let path = state.unit_path(&run.id, index);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        crate::chapter_audio::wav::write_wav(&path, &silence).unwrap();
        state.publish_media(&format!("run-1-u{index}"), path);
        db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapter_audio_units SET status = 'done', media_id = ?, duration_ms = 1000 WHERE run_id = ? AND \"index\" = ?",
            [
                format!("run-1-u{index}").into(),
                run.id.clone().into(),
                (index as i32).into(),
            ],
        ))
        .await
        .unwrap();
    }
    let final_path = state.final_path(&run.id);
    crate::chapter_audio::wav::write_wav(&final_path, &silence).unwrap();
    state.publish_media("run-1-final", final_path);
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE chapter_audio_runs SET status = 'succeeded', stage = 'finished', completed_units = 2, final_media_id = 'run-1-final', final_duration_ms = 2000, adoption = 'adopted' WHERE id = ?",
        [run.id.clone().into()],
    ))
    .await
    .unwrap();

    let target = ChapterTarget {
        project_id: "project",
        chapter_id: "chapter",
    };
    let adopted = valid_adopted_run(&db, &state, target, ChapterAudioMode::Narrator)
        .await
        .unwrap()
        .expect("complete valid adopted run should be eligible");
    let adopted_units = store::units(&db, &adopted.id).await.unwrap();
    let mut edited_plan = initial_plan.clone();
    edited_plan.units[0].config.as_mut().unwrap().style = NarrationStyle::pending(0);
    edited_plan.units[1].config.as_mut().unwrap().style =
        NarrationStyle::explicit(NarrationCue::Anger);

    let scope = reuse::redo_scope(&adopted, &adopted_units, &edited_plan, |unit| {
        state.readable_unit(unit)
    });
    assert_eq!(scope.redo_indexes(), &[1]);
    assert_eq!(scope.inherited().len(), 1);
    assert_eq!(scope.inherited()[0].0, 0);

    // Once chapter boundaries shift, arrangement::valid rejects the stale adopted run.
    db.execute_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "UPDATE chapters SET end = ? WHERE id = 'chapter'",
        [((binding.end - 1) as i32).into()],
    ))
    .await
    .unwrap();
    assert!(
        valid_adopted_run(&db, &state, target, ChapterAudioMode::Narrator)
            .await
            .unwrap()
            .is_none()
    );
}
