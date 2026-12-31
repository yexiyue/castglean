use super::*;
use crate::ai::{self, messages::MessagePart, output::Output, runs};
use crate::database::entity::analysis_window;
use crate::database::entity::character;
use crate::{
    ai::{Configuration, CreateSession, StartRun, Trigger},
    llm::ModelSelection,
    project,
};
use sea_orm::{ActiveModelTrait, ConnectionTrait, EntityTrait, Set, TransactionTrait};

// These domain tests call publication directly, so they also act as the task owner.
async fn publish_and_finish(
    db: &DatabaseConnection,
    lease: &Job,
    input: &input::Input,
    segments: Vec<Segment>,
    characters: Vec<Character>,
    text: &str,
) -> Result<(), ai::RunFailure> {
    super::super::publication::publish(
        db,
        lease,
        input,
        segments,
        characters,
        Default::default(),
        text,
    )
    .await?;
    runs::finish(db, lease.parent(), ai::RunStatus::Succeeded, None)
        .await
        .map(|_| ())
        .map_err(|_| ai::RunFailure::StorageFailed)
}

#[tokio::test]
async fn chapter_progress_rejects_an_unknown_run() {
    let (_root, db, session) = fixture().await;
    let (run, _) = start(&db, &session).await;
    let progress = super::super::observation::progress;
    assert!(progress(&db, run.id()).await.is_ok());
    assert!(matches!(
        progress(&db, "different-run").await,
        Err(AnalysisError::NotFound)
    ));
}

#[tokio::test]
async fn progress_reports_review_before_counting_the_window_complete() {
    use std::sync::{Arc, mpsc};
    use std::time::Duration;
    use tokio::sync::Notify;

    let requested = Arc::new(Notify::new());
    let started = Arc::clone(&requested);
    let (release, waiting) = mpsc::channel();
    let server = crate::llm::test_support::Fixture::new(move |index, _, body| {
        if index == 1 {
            started.notify_one();
            waiting.recv_timeout(Duration::from_secs(20)).unwrap();
        }
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let (_settings, state, selection, _) = crate::llm::test_support::configured(&server.endpoint);
    let connection = state.acquire_for_run(&selection).unwrap();
    let model = crate::llm::configured_model(&connection, None, None).unwrap();
    let (root, db, session) = fixture().await;
    let (lease, _) = start(&db, &session).await;
    let run_id = lease.id().to_owned();
    let worker_db = db.clone();
    let worker = tokio::spawn(async move {
        execute(
            &worker_db,
            root.path(),
            &lease,
            Models::fixture(model, None, None),
            &CancellationToken::new(),
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(15), requested.notified())
        .await
        .unwrap();
    let progress = super::super::observation::progress;
    let reviewing = progress(&db, &run_id).await;
    release.send(()).unwrap();
    let reviewing = reviewing.unwrap();
    assert_eq!(reviewing.agent.unwrap().stage, "review");
    assert_eq!(reviewing.completed, 0);
    worker.await.unwrap().unwrap();
    let complete = progress(&db, &run_id).await.unwrap();
    assert_eq!(complete.agent.unwrap().stage, "completed");
    assert_eq!(complete.completed, complete.total);
}

async fn fixture() -> (tempfile::TempDir, DatabaseConnection, String) {
    let (root, db, state) = project::test_support::fixture().await;
    project::store::save(&db, root.path(), &state, None)
        .await
        .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    ai::create_session(
        &db,
        CreateSession {
            id: id.clone(),
            project_id: "project".into(),
            title: "分析".into(),
        },
    )
    .await
    .unwrap();
    (root, db, id)
}
async fn imported_fixture() -> (tempfile::TempDir, DatabaseConnection, String) {
    imported_fixture_with_text(None).await
}
async fn imported_fixture_with_text(
    override_text: Option<&str>,
) -> (tempfile::TempDir, DatabaseConnection, String) {
    use crate::novel_import::{
        confirm::{ImportSource, confirm},
        selection::Selections,
    };
    let (root, db, mut state) = project::test_support::fixture().await;
    let text = override_text
        .map(str::to_owned)
        .unwrap_or_else(|| state.document.project.sources[0].text.clone());
    state.document.project.sources.clear();
    state.document.project.chapters.clear();
    state.edit.rules = serde_json::to_value(crate::project::detection::builtin()).unwrap();
    project::store::save(&db, root.path(), &state, None)
        .await
        .unwrap();
    let path = root.path().join("公开合成原文.txt");
    std::fs::write(&path, &text).unwrap();
    let selections = Selections::default();
    let preview = selections.select(&path).unwrap();
    confirm(
        &db,
        root.path(),
        &selections,
        ImportSource {
            project_id: "project".into(),
            revision: 1,
            selection_id: preview.id,
            encoding: preview.encoding,
            split: true,
            command_id: uuid::Uuid::new_v4().to_string(),
        },
    )
    .await
    .unwrap();
    let mut state = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    assert_eq!(state.document.project.chapters.len(), 2);
    assert_eq!(state.document.project.sources[0].text, text);
    let previous = state.document.project.revision;
    state.document.project.revision += 1;
    state.document.project.chapters[0].id = "chapter".into();
    project::store::save(&db, root.path(), &state, Some(previous))
        .await
        .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    ai::create_session(
        &db,
        CreateSession {
            id: id.clone(),
            project_id: "project".into(),
            title: "导入后的章节分析".into(),
        },
    )
    .await
    .unwrap();
    (root, db, id)
}
async fn start(db: &DatabaseConnection, session: &str) -> (Job, input::Input) {
    let run = ai::start_run(
        db,
        StartRun {
            resume: Vec::new(),
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Analyze,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                audition: None,
                selection: None,
            }),
            session_id: session.into(),
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: Configuration {
                reasoning: None,
                selection: ModelSelection {
                    connection_id: "connection".into(),
                    model_id: "model".into(),
                },
                revision: 1,
            },
            confirm_rebind: false,
            expected_project_revision: crate::database::entity::project::Entity::find_by_id(
                "project",
            )
            .one(db)
            .await
            .unwrap()
            .unwrap()
            .revision as u32,
            trigger: Trigger::Message {
                message: "分析本章".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    let lease = runs::claim(db, &run.id, &uuid::Uuid::new_v4().to_string())
        .await
        .unwrap()
        .unwrap();
    let job = claim_job(db, &lease).await;
    let input = input::read(db, job.id()).await.unwrap();
    let output = Output::new(db.clone(), lease.clone());
    output.start(1).await.unwrap();
    (job, input)
}

async fn claim_job(db: &DatabaseConnection, lease: &runs::Lease) -> Job {
    let row = crate::chapter_analysis::jobs::for_chapter(db, lease.run_id(), "chapter")
        .await
        .unwrap()
        .unwrap();
    assert_ne!(row.id, lease.run_id());
    Job::claim(db, &row.id, Some(lease)).await.unwrap()
}
fn segment(binding: &SourceBinding) -> Segment {
    Segment {
        id: uuid::Uuid::new_v4().to_string(),
        range: ByteRange {
            start: binding.start,
            end: binding.end,
        },
        kind: SegmentKind::Speech,
        attribution: Attribution::Unknown,
        review: ReviewStatus::Unreviewed,
        evidence: vec![Evidence {
            range: ByteRange {
                start: binding.start,
                end: binding.end,
            },
            reason: "公开合成原文".into(),
        }],
        reason: "证据不足保留未知".into(),
        cue: None,
    }
}

mod editing;
mod emotion;

#[tokio::test]
#[ignore = "explicit real synthesis using prepared Kokoro resources"]
async fn imported_chapter_analysis_binding_synthesis_pause_export() {
    use crate::voice_binding::{
        BindingTarget, TestBindingEdit, TestBindingOrigin, TestCatalogView, VoiceRef,
        test_apply_binding,
    };
    let source = format!(
        "第一章 渡口\n{}\n第二章 归途\n晨风吹过树林。\n",
        "夕阳落在河面上，木船慢慢靠近岸边。旅人收起手中的信，沿着石阶走向远处的灯火。".repeat(4)
    );
    let (root, db, session) = imported_fixture_with_text(Some(&source)).await;
    let (lease, input) = start(&db, &session).await;
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    let server = crate::llm::test_support::Fixture::new(|index, _, body| {
        (200, crate::chapter_analysis::fixture_response(body, index))
    });
    let (_config, llm, selection, _) = crate::llm::test_support::configured(&server.endpoint);
    let connection = llm.acquire_for_run(&selection).unwrap();
    let model = crate::llm::configured_model(&connection, None, None).unwrap();
    execute(
        &db,
        root.path(),
        &lease,
        Models::fixture(model, Some(512), None),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let project = project::store::read(&db, root.path(), "project")
        .await
        .unwrap();
    let voice = VoiceRef::Preset {
        backend: "kokoro".into(),
        model: "1.1-zh-g2pw".into(),
        voice: "zf_001".into(),
    };
    let catalog = TestCatalogView::from_parts(
        [],
        [("kokoro".into(), "1.1-zh-g2pw".into(), "zf_001".into())],
    );
    test_apply_binding(
        &db,
        "project",
        &BindingTarget::Narrator,
        &uuid::Uuid::new_v4().to_string(),
        project.document.project.revision,
        0,
        &catalog,
        TestBindingEdit::Bind {
            clone_route: None,
            voice,
            origin: TestBindingOrigin::Manual,
        },
    )
    .await
    .unwrap();
    let cache = std::env::var_os("TALETWILL_HUB_CACHE").expect("set TALETWILL_HUB_CACHE");
    let engine = crate::engine::EngineState::new(
        root.path().join("engine.json"),
        cache.into(),
        root.path().join("engine-data"),
        root.path().join("engine-cache"),
    );
    let plan = match crate::chapter_audio::plan::build(
        &db,
        root.path(),
        &engine,
        crate::chapter_audio::plan::Request {
            use_wetts: false,
            project_id: "project",
            chapter_id: "chapter",
            input: crate::chapter_audio::ChapterAudioInput::MultiRole { device: None },
            auto_style: false,
        },
        |_, _, _| Ok(crate::engine::InferenceDevice::Cpu),
    )
    .await
    .unwrap()
    {
        crate::chapter_audio::plan::Outcome::Ready(plan) => plan,
        crate::chapter_audio::plan::Outcome::Blocked(blockers) => {
            panic!("unexpected blockers: {blockers:?}")
        }
    };
    assert!(!plan.units.is_empty());
    assert!(plan.units.iter().all(|unit| unit.voice == "zf_001"));
    assert_eq!(plan.source_sha256, input.dependencies.source.sha256);
    assert_eq!(
        plan.units.first().unwrap().range.start,
        input.dependencies.source.start
    );
    assert_eq!(
        plan.units.last().unwrap().range.end,
        input.dependencies.source.end
    );
    assert_eq!(
        query::read_text(root.path(), &input.dependencies.source).unwrap(),
        text
    );
    crate::chapter_audio::exercise_real_plan(&db, root.path(), &engine, &text, plan)
        .await
        .unwrap();
    assert_eq!(
        query::read_text(root.path(), &input.dependencies.source).unwrap(),
        text
    );
}

mod recovery;
#[tokio::test]
async fn normal_followup_discusses_instead_of_resuming_analysis() {
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let text = query::read_text(root.path(), &input.dependencies.source).unwrap();
    publish_and_finish(
        &db,
        &lease,
        &input,
        vec![segment(&input.dependencies.source)],
        vec![],
        &text,
    )
    .await
    .unwrap();
    let next = ai::start_run(
        &db,
        StartRun {
            resume: Vec::new(),
            workspace_context: Some(ai::WorkspaceContext {
                action: ai::WorkspaceAction::Auto,
                chapter_id: Some("chapter".into()),
                analysis_base_revision: None,
                audition: None,
                selection: None,
            }),
            session_id: session,
            request_id: uuid::Uuid::new_v4().to_string(),
            configuration: input.configuration,
            confirm_rebind: false,
            expected_project_revision: 1,
            trigger: Trigger::Continue {
                run_id: lease.parent().run_id().into(),
                message: "解释这个未知归属".into(),
            },
        },
        None,
    )
    .await
    .unwrap();
    assert!(
        crate::chapter_analysis::jobs::for_chapter(&db, &next.id, "chapter")
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        next.workspace_context.unwrap().action,
        ai::WorkspaceAction::Auto
    );
}

#[tokio::test]
async fn identities_are_explicit_shared_metadata_and_chapter_local_reuse() {
    use super::super::characters::{self, CharacterEdit};
    let (root, db, session) = fixture().await;
    let (lease, input) = start(&db, &session).await;
    let b = &input.dependencies.source;
    let text = query::read_text(root.path(), b).unwrap();
    let make = |id: &str| Character {
        id: id.into(),
        project_id: "project".into(),
        display_name: "同名人物".into(),
        status: CharacterStatus::Candidate,
        revision: 1,
        origin: b.clone(),
        evidence: vec![Evidence {
            range: ByteRange {
                start: b.start,
                end: b.end,
            },
            reason: "合成出处".into(),
        }],
    };
    let mut s = segment(b);
    s.attribution = Attribution::Resolved {
        character_id: "candidate-a".into(),
    };
    publish_and_finish(
        &db,
        &lease,
        &input,
        vec![s],
        vec![make("candidate-a"), make("candidate-b")],
        &text,
    )
    .await
    .unwrap();
    characters::edit(
        &db,
        root.path(),
        "project",
        "candidate-b",
        &uuid::Uuid::new_v4().to_string(),
        1,
        CharacterEdit::Confirm,
    )
    .await
    .unwrap();
    // 角色确认不代替片段确认；归属已明确，异常驱动口径下不计入待检查。
    let confirmed = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    assert_eq!(confirmed.pending_count, 0);
    let confirmed_version =
        query::version(&db, "project", confirmed.version_id.as_deref().unwrap())
            .await
            .unwrap();
    assert_eq!(
        confirmed_version.segments[0].review,
        ReviewStatus::Unreviewed
    );
    characters::edit(
        &db,
        root.path(),
        "project",
        "candidate-a",
        &uuid::Uuid::new_v4().to_string(),
        1,
        CharacterEdit::Reuse {
            chapter_id: "chapter".into(),
            existing_id: "candidate-b".into(),
            expected_analysis_revision: 1,
        },
    )
    .await
    .unwrap();
    let snapshot = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let v = query::version(&db, "project", snapshot.version_id.as_deref().unwrap())
        .await
        .unwrap();
    assert_eq!(
        v.segments[0].attribution,
        Attribution::Resolved {
            character_id: "candidate-b".into()
        }
    );
    assert_eq!(v.segments[0].review, ReviewStatus::Unreviewed);
    assert!(v.protections.iter().any(|protection| {
        protection.range == v.segments[0].range
            && protection
                .fields
                .contains(&crate::chapter_analysis::types::ProtectedField::Attribution)
    }));
    assert!(
        characters::edit(
            &db,
            root.path(),
            "project",
            "candidate-b",
            &uuid::Uuid::new_v4().to_string(),
            2,
            CharacterEdit::Rename {
                name: "新名字".into(),
                expected_affected_chapters: vec![]
            }
        )
        .await
        .is_err()
    );
    characters::edit(
        &db,
        root.path(),
        "project",
        "candidate-b",
        &uuid::Uuid::new_v4().to_string(),
        2,
        CharacterEdit::Rename {
            name: "新名字".into(),
            expected_affected_chapters: vec!["chapter".into()],
        },
    )
    .await
    .unwrap();
    characters::edit(
        &db,
        root.path(),
        "project",
        "candidate-b",
        &uuid::Uuid::new_v4().to_string(),
        3,
        CharacterEdit::Alias {
            name: "别名".into(),
            evidence: Evidence {
                range: ByteRange {
                    start: b.start,
                    end: b.end,
                },
                reason: "人工确认别名关系".into(),
            },
            chapter_id: "chapter".into(),
            expected_affected_chapters: vec!["chapter".into()],
        },
    )
    .await
    .unwrap();
    let (_next, new_input) = start(&db, &session).await;
    assert_eq!(new_input.characters.len(), 2);
    assert!(new_input.characters.iter().any(|c| c.id == "candidate-b"));
    assert!(
        new_input
            .characters
            .iter()
            .any(|c| c.status == CharacterStatus::Candidate)
    );
    assert_eq!(new_input.aliases[0].name, "别名");
    db.execute_raw(sea_orm::Statement::from_string(
        sea_orm::DbBackend::Sqlite,
        "UPDATE projects SET revision=revision+1 WHERE id='project'",
    ))
    .await
    .unwrap();
    store::check_dependencies(&db, &new_input.dependencies, true)
        .await
        .unwrap();
    characters::edit(
        &db,
        root.path(),
        "project",
        "candidate-b",
        &uuid::Uuid::new_v4().to_string(),
        4,
        CharacterEdit::Rename {
            name: "又一个名字".into(),
            expected_affected_chapters: vec!["chapter".into()],
        },
    )
    .await
    .unwrap();
    assert_eq!(
        store::check_dependencies(&db, &new_input.dependencies, true)
            .await
            .unwrap_err(),
        AnalysisError::Conflict
    );
}

#[tokio::test]
#[ignore = "opt-in real model; public synthetic text only; endpoint and model must be explicitly selected"]
async fn selected_real_model_public_chapter_acceptance() {
    let endpoint = std::env::var("TALETWILL_REAL_ANALYSIS_ENDPOINT").expect("explicit endpoint");
    let model_id = std::env::var("TALETWILL_REAL_ANALYSIS_MODEL").expect("explicit model");
    let (_config, state, selection, _revision) =
        crate::llm::test_support::configured_with_model(&endpoint, &model_id);
    let connection = state.acquire_for_run(&selection).unwrap();
    let model =
        crate::llm::configured_model(&connection, Some(std::sync::Arc::new(|_| Ok(()))), None)
            .unwrap();
    let (root, db, mut project) = crate::project::test_support::fixture().await;
    let text = "第一章 灯下\n阿岚推开门：“小舟，雨停了。”\n小舟回答：“我听见了。”\n阿岚心想：也许我们能赶上末班车。\n窗外忽然传来一句：“等等我！”\n隔着门，两人无法辨认最后的声音。\n";
    let source = &mut project.document.project.sources[0];
    source.text = text.into();
    source.sha256 = crate::project::hash(text.as_bytes());
    source.raw_sha256 = source.sha256.clone();
    crate::project::publish_source(root.path(), source, text.as_bytes()).unwrap();
    project.document.project.chapters[0].end = text.len() as u32;
    crate::project::store::save(&db, root.path(), &project, None)
        .await
        .unwrap();
    let session = ai::create_session(
        &db,
        CreateSession {
            id: uuid::Uuid::new_v4().to_string(),
            project_id: "project".into(),
            title: "公开合成短章".into(),
        },
    )
    .await
    .unwrap();
    let (lease, _input) = start(&db, &session.id).await;
    let started = std::time::Instant::now();
    let outcome = crate::llm::test_support::PUBLIC_ACCEPTANCE
        .scope(
            true,
            execute(
                &db,
                root.path(),
                &lease,
                Models::fixture(model, None, None),
                &CancellationToken::new(),
            ),
        )
        .await;
    eprintln!(
        "public chapter model={model_id}, elapsed_ms={}, outcome={outcome:?}",
        started.elapsed().as_millis()
    );
    outcome.unwrap();
    let snapshot = query::snapshot(&db, root.path(), "project", "chapter")
        .await
        .unwrap();
    let version = query::version(&db, "project", snapshot.version_id.as_deref().unwrap())
        .await
        .unwrap();
    let characters = query::characters(&db, "project").await.unwrap();
    for s in &version.segments {
        let speaker = match &s.attribution {
            Attribution::Resolved { character_id } => characters
                .iter()
                .find(|c| c.id == *character_id)
                .map(|c| c.display_name.clone())
                .unwrap_or_default(),
            other => format!("{other:?}"),
        };
        eprintln!(
            "{:?} / {speaker}: {:?}",
            s.kind,
            &text[s.range.start as usize..s.range.end as usize]
        );
    }
    assert!(
        version
            .segments
            .iter()
            .all(|s| s.review == ReviewStatus::Unreviewed)
    );
    let history = ai::history_page(&db, &session.id, None, 100).await.unwrap();
    for m in history.messages {
        if let Some(usage) = m.usage {
            eprintln!("provider usage={usage:?}");
        }
    }
}

mod reanalysis;

#[tokio::test]
async fn recovered_chapter_rejects_old_writes_and_failure_notifications() {
    use crate::{chapter_analysis::jobs, database::entity::analysis_job};
    let (_root, db, session) = fixture().await;
    let (first, _) = start(&db, &session).await;
    let parent = first.parent();
    let tx = db.begin().await.unwrap();
    jobs::interrupt_parent(&tx, parent.run_id(), true)
        .await
        .unwrap();
    tx.commit().await.unwrap();
    let second = Job::claim(&db, first.id(), Some(parent)).await.unwrap();
    assert!(second.generation() > first.generation());
    let tx = db.begin().await.unwrap();
    assert!(first.checkpoint(&tx, serde_json::json!({})).await.is_err());
    tx.rollback().await.unwrap();
    first.fail(&db, ai::RunFailure::Unknown).await.unwrap();
    let row = analysis_job::Entity::find_by_id(first.id())
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.status, "running");
    assert_eq!(row.generation, second.generation());
    assert!(row.checkpoint.is_none());

    db.execute_unprepared("UPDATE ai_runs SET generation = generation + 1")
        .await
        .unwrap();
    assert!(second.fail(&db, ai::RunFailure::Unknown).await.is_err());
    let job = analysis_job::Entity::find_by_id(second.id())
        .one(&db)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(job.status, "running");
}
