//! 存储测试：单活动任务约束、单元计数、取消意图与启动恢复。
use super::*;
use crate::chapter_audio::{
    plan::{PlannedUnit, SynthesisDevice, UnitConfig},
    reuse::{plan_matches, resumable, retake_scope},
};
use crate::voice_binding::BindingTarget;
use sea_orm::{DbBackend, Statement};

async fn db() -> (tempfile::TempDir, DatabaseConnection) {
    let root = tempfile::tempdir().unwrap();
    let db = crate::database::open(&root.path().join("test.sqlite3"))
        .await
        .unwrap();
    for sql in [
        "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
        "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap();
    }
    db.execute_raw(Statement::from_string(
        DbBackend::Sqlite,
        "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, 20, 0, 0, '[]')",
    ))
    .await
    .unwrap();
    (root, db)
}

fn plan(units: usize) -> Plan {
    Plan {
        version_id: Some("v1".into()),
        source_id: "s".into(),
        source_sha256: "sha".into(),
        units: (0..units)
            .map(|i| PlannedUnit {
                segment_id: format!("s{i}"),
                range: ByteRange {
                    start: i as u32 * 3,
                    end: i as u32 * 3 + 3,
                },
                line: i as u32,
                target: BindingTarget::Narrator.into(),
                voice: "zf_001".into(),
                config: UnitConfig::fixture(),
                empty: i == 0,
            })
            .collect(),
    }
}

mod lifecycle;
mod playback;
#[tokio::test]
async fn real_structure_edit_preserves_manual_correction_and_existing_wav() {
    use crate::chapter_audio::arrangement;
    use crate::project::{self, edits::ProjectEdit};
    let (root, db, state) = project::test_support::fixture().await;
    project::store::save(&db, root.path(), &state, None)
        .await
        .unwrap();
    // Use the normal deterministic partitioner, then protect the first title manually.
    let id = uuid::Uuid::new_v4().to_string();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        1,
        &id,
        ProjectEdit::Rules {
            rules: crate::project::detection::builtin(),
        },
    )
    .await
    .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        2,
        &id,
        ProjectEdit::Boundary {
            correction: project::Correction {
                source_id: "source".into(),
                line: 0,
                include: true,
                title: Some("人工标题".into()),
                volume_id: None,
            },
        },
    )
    .await
    .unwrap();
    let before = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    let chapter = before
        .document
        .project
        .chapters
        .iter()
        .find(|chapter| chapter.heading == Some(0))
        .unwrap();
    let chapter_id = chapter.id.clone();
    for sql in [
        format!("INSERT INTO analysis_versions VALUES ('v1','project','{chapter_id}',NULL,'{{}}','1')"),
        format!("INSERT INTO analysis_states VALUES ('{chapter_id}','project','v1',1,1,NULL)"),
        r#"INSERT INTO voice_bindings VALUES ('b','project','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#.into(),
    ] { db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql)).await.unwrap(); }
    let plan = Plan {
        version_id: Some("v1".into()),
        source_id: "source".into(),
        source_sha256: before.document.project.sources[0].sha256.clone(),
        units: vec![PlannedUnit {
            segment_id: "segment".into(),
            range: ByteRange {
                start: chapter.start,
                end: chapter.end,
            },
            line: 0,
            target: BindingTarget::Narrator.into(),
            voice: "zf_001".into(),
            config: UnitConfig::fixture(),
            empty: false,
        }],
    };
    insert(
        &db,
        "history-run",
        "project",
        &chapter_id,
        &plan,
        SourceCheck::Fixture,
    )
    .await
    .unwrap();
    let audio = ChapterAudioState::new(root.path().join("chapter-audio"));
    std::fs::create_dir_all(audio.run_dir("history-run")).unwrap();
    let path = audio.unit_path("history-run", 0);
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 24000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let mut writer = hound::WavWriter::create(&path, spec).unwrap();
    writer.write_sample::<i16>(123).unwrap();
    writer.finalize().unwrap();
    let unit = units(&db, "history-run").await.unwrap().remove(0);
    complete_unit(&db, "history-run", &unit.id, Some(("history-media", 1.0)))
        .await
        .unwrap();
    let bytes = std::fs::read(&path).unwrap();
    let run = find(&db, "history-run").await.unwrap();
    assert!(!arrangement::read(&db, &run).await.unwrap().stale);
    let id = uuid::Uuid::new_v4().to_string();
    project::edits::apply(
        &db,
        root.path(),
        "project",
        3,
        &id,
        ProjectEdit::Boundary {
            correction: project::Correction {
                source_id: "source".into(),
                line: 1,
                include: true,
                title: Some("新增章节".into()),
                volume_id: None,
            },
        },
    )
    .await
    .unwrap();
    let after = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    assert!(
        after
            .document
            .project
            .chapters
            .iter()
            .any(|chapter| chapter.id == chapter_id && chapter.title == "人工标题")
    );
    assert_eq!(
        after.document.project.sources[0].sha256,
        before.document.project.sources[0].sha256
    );
    assert!(
        arrangement::read(&db, &find(&db, "history-run").await.unwrap())
            .await
            .unwrap()
            .stale
    );
    assert_eq!(
        units(&db, "history-run").await.unwrap()[0]
            .media_id
            .as_deref(),
        Some("history-media")
    );
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
}

#[tokio::test]
async fn assistant_tasks_restore_the_same_run_and_check_ready_media() {
    let (root, db) = db().await;
    let state = ChapterAudioState::new(root.path().join("chapter-audio"));
    let plan = plan(3);
    for index in 0..6 {
        let id = format!("recent-{index}");
        insert(&db, &id, "p", "c", &plan, SourceCheck::Fixture)
            .await
            .unwrap();
        let terminal = finish(
            &db,
            &id,
            Finish {
                status: ChapterAudioStatus::Cancelled,
                error: None,
                detail: None,
                failed: None,
                product: None,
                settled: None,
            },
        )
        .await
        .unwrap();
        let mut terminal = terminal.into_active_model();
        terminal.finished_at = Set(Some("1".into()));
        terminal.update(&db).await.unwrap();
    }
    let id = "recent-0";
    resume(&db, id, SourceCheck::Fixture).await.unwrap();
    let unit = units(&db, id).await.unwrap().remove(1);
    complete_unit(&db, id, &unit.id, Some(("media-done", 900.0)))
        .await
        .unwrap();
    let path = state.unit_path(id, 1);
    std::fs::create_dir_all(state.run_dir(id)).unwrap();
    std::fs::write(&path, b"wav").unwrap();
    state.publish_media("media-done", path.clone());
    let tasks = recent_tasks(&db, &state, "p").await.unwrap();
    assert_eq!(tasks.len(), 5);
    assert_eq!(tasks[0].run.id, id);
    assert_eq!(tasks[0].preview_unit_index, Some(1));
    assert_eq!(tasks[0].run.completed_units, 1);
    assert!(
        recent_tasks(&db, &state, "another-project")
            .await
            .unwrap()
            .is_empty()
    );

    drop(db);
    let reopened = crate::database::open(&root.path().join("test.sqlite3"))
        .await
        .unwrap();
    let recovered_state = ChapterAudioState::new(root.path().join("chapter-audio"));
    recover(&reopened, &recovered_state).await.unwrap();
    let now = recent_tasks(&reopened, &recovered_state, "p")
        .await
        .unwrap();
    let restored = now.iter().find(|task| task.run.id == id).unwrap();
    assert_eq!(restored.run.status, ChapterAudioStatus::Interrupted);
    assert_eq!(restored.preview_unit_index, Some(1));
    assert_eq!(restored.run.completed_units, 1);
    std::fs::remove_file(path).unwrap();
    let missing = recent_tasks(&reopened, &recovered_state, "p")
        .await
        .unwrap();
    assert_eq!(
        missing
            .iter()
            .find(|task| task.run.id == id)
            .unwrap()
            .preview_unit_index,
        None
    );
    assert!(!any_active(&reopened).await.unwrap());
}

fn audio_state(root: &tempfile::TempDir) -> ChapterAudioState {
    ChapterAudioState::new(root.path().join("audio"))
}

fn has_audio_in(state: &ChapterAudioState) -> impl Fn(&unit::Model) -> bool + '_ {
    move |unit: &unit::Model| {
        unit.media_id
            .as_deref()
            .and_then(|id| state.media_path(id))
            .is_some()
    }
}

/// 把章节范围、采用的分析和旁白绑定对齐到测试计划，供采用与编排校验读取。
async fn current_plan(db: &DatabaseConnection, end: i32) {
    for sql in [
        format!("UPDATE chapters SET end = {end} WHERE id = 'c'"),
        "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')".to_owned(),
        "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)".to_owned(),
        r#"INSERT INTO voice_bindings VALUES ('b','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#.to_owned(),
    ] {
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
            .await
            .unwrap();
    }
}

/// 把任务里的待合成单元写成真实可播放的 WAV，并以成功终态提交。
async fn generated(db: &DatabaseConnection, state: &ChapterAudioState, run_id: &str) -> run::Model {
    std::fs::create_dir_all(state.run_dir(run_id)).unwrap();
    let spec = hound::WavSpec {
        channels: 1,
        sample_rate: 24000,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    for row in units(db, run_id)
        .await
        .unwrap()
        .into_iter()
        .filter(|row| row.status == "pending")
    {
        let index = u32::try_from(row.index).unwrap();
        let path = state.unit_path(run_id, index);
        let mut writer = hound::WavWriter::create(&path, spec).unwrap();
        for _ in 0..2400 {
            writer.write_sample(123i16).unwrap();
        }
        writer.finalize().unwrap();
        let media = media_id();
        state.publish_media(&media, path);
        complete_unit(db, run_id, &row.id, Some((&media, 100.0)))
            .await
            .unwrap();
    }
    finish(
        db,
        run_id,
        Finish {
            status: ChapterAudioStatus::Succeeded,
            error: None,
            detail: None,
            failed: None,
            product: Some(("final", 300.0)),
            settled: None,
        },
    )
    .await
    .unwrap()
}

mod versions;
