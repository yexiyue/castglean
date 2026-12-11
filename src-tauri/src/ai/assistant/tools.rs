//! Database-backed model tools. No tool can adopt, discard or undo a proposal.
use crate::novel_import::splitting::{
    PreparedProposal, ProposalAction, compare_rules, hashes, propose_for_call,
};
use crate::{
    ai::{
        self,
        dispatch::{Call, ToolDispatch},
        runs::Lease,
    },
    database::entity::{ai_run, ai_session},
    project::detection::{HeadingRule, ImportIssue},
    project::{self, ProjectError, line_ranges, store::LocalProject},
};
use sea_orm::{DatabaseConnection, EntityTrait, TransactionTrait};
use serde_json::Value;
#[cfg(test)]
use serde_json::json;
use std::{path::PathBuf, sync::Arc};
use tokio_util::sync::CancellationToken;

#[derive(Debug, thiserror::Error)]
enum ToolFailure {
    #[error("invalid_arguments")]
    InvalidArguments,
    #[error("tool_not_offered")]
    NotOffered,
    #[error("{0}")]
    Domain(#[from] splitting::SplitError),
    #[error("{0}")]
    Execution(String),
}
impl From<ProjectError> for ToolFailure {
    fn from(e: ProjectError) -> Self {
        Self::Domain(e.into())
    }
}
impl From<ai::AiError> for ToolFailure {
    fn from(e: ai::AiError) -> Self {
        Self::Domain(e.into())
    }
}
impl From<ai::RunFailure> for ToolFailure {
    fn from(failure: ai::RunFailure) -> Self {
        let reason = serde_json::to_value(failure).ok();
        Self::Execution(
            reason
                .as_ref()
                .and_then(serde_json::Value::as_str)
                .unwrap_or("unknown")
                .to_owned(),
        )
    }
}
impl From<sea_orm::DbErr> for ToolFailure {
    fn from(e: sea_orm::DbErr) -> Self {
        Self::Domain(e.into())
    }
}

#[derive(Clone)]
pub(crate) struct WorkspaceTools {
    pub model: Option<ai::tasks::Model>,
    pub app: Option<tauri::AppHandle>,
    #[cfg(test)]
    pub experiment: Option<Arc<ai::efficiency::Experiment>>,
    pub catalog: Option<crate::voice_binding::CatalogProvider>,
    pub db: DatabaseConnection,
    pub root: PathBuf,
    pub lease: Lease,
    pub dispatch: ToolDispatch,
    pub token: CancellationToken,
    pub workers: Arc<tokio::sync::Semaphore>,
}
mod arguments;
use arguments::*;
mod adapter;
mod analysis;
mod professional;
mod read;
pub(crate) mod splitting;
pub(super) use adapter::Scope;

impl WorkspaceTools {
    async fn execute_command(
        &self,
        name: &str,
        args: Value,
        command: Result<Command, ToolFailure>,
    ) -> Result<Value, ToolFailure> {
        let call = self.dispatch.accepted(name, &args).await?;
        if self.token.is_cancelled() {
            return Err(ProjectError::Cancelled.into());
        }
        let command = command?;
        let workflow = professional::Workflow::from_command(&command);
        // A recovered call uses its committed catalog snapshot.
        let casting_catalog = if matches!(command, Command::CastVoices(_))
            && !professional::Intents::read_run(&self.db, self.lease.run_id())
                .await?
                .owns_cast(&call.id)
        {
            match self.catalog.clone() {
                Some(provider) => Some(
                    tauri::async_runtime::spawn_blocking(move || provider())
                        .await
                        .map_err(|_| ai::AiError::StorageFailed)
                        .and_then(|catalog| catalog.map_err(|_| ai::AiError::StorageFailed)),
                ),
                None => None,
            }
        } else {
            None
        };
        if self.token.is_cancelled() {
            return Err(ProjectError::Cancelled.into());
        }
        let tx = self.db.begin().await?;
        let run = ai::runs::lock(&tx, &self.lease, false).await?;
        let session = ai_session::Entity::find_by_id(self.lease.session_id())
            .one(&tx)
            .await?
            .ok_or(ai::AiError::NotFound)?;
        let context: Option<ai::WorkspaceContext> = run
            .workspace_context
            .clone()
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| ai::AiError::StorageFailed)?;
        let scope = Scope::from_context(&session.task_kind, context.as_ref())?;
        let selection = matches!(command, Command::SuggestSelectionAttribution(_));
        if (scope == Scope::Selection) != selection {
            return Err(ToolFailure::NotOffered);
        }
        if let Some(workflow) = workflow {
            let acceptance = professional::Acceptance {
                tx: &tx,
                lease: &self.lease,
                project_id: &session.project_id,
                run: &run,
                context: context.as_ref().ok_or(ai::AiError::InvalidRequest)?,
            };
            if let professional::Workflow::Analyze(chapter) = workflow
                && call.delegated
            {
                let chapter = chapter.ok_or(ToolFailure::InvalidArguments)?;
                acceptance.check_analysis_target(chapter, &call).await?;
                return self
                    .analyze_delegated(tx, &session.project_id, chapter, &run, &call)
                    .await;
            }
            let target = acceptance.freeze(&call, workflow, casting_catalog).await?;
            ai::runs::commit(tx, &self.lease).await?;
            return self.run_workflow(&session.project_id, target).await;
        }
        #[cfg(test)]
        if let Command::CompareRules(args) = &command
            && self
                .experiment
                .as_ref()
                .is_some_and(|e| e.profile == ai::efficiency::Profile::Atomic)
            && args.variants.len() > 1
        {
            return Err(ToolFailure::InvalidArguments);
        }

        let output = match command {
            Command::UpdatePlan(plan) => {
                plan.validate().map_err(|_| ToolFailure::InvalidArguments)?;
                if !call.delegated {
                    plan.store(&tx, &session.id).await?;
                }
                serde_json::json!(plan.items)
            }
            Command::RequestInput(RequestInput { message }) => {
                let interrupt =
                    ai::interrupts::request(&tx, &self.lease, &call.id, &message).await?;
                serde_json::json!({"status": "waiting", "interruptId": interrupt["id"]})
            }
            Command::SuggestSelectionAttribution(reply) => {
                let selection = context
                    .and_then(|context| context.selection)
                    .filter(|target| target.source.project_id == session.project_id)
                    .ok_or(ai::AiError::InvalidRequest)?;
                let suggestion =
                    crate::chapter_analysis::suggest_selection_attribution(&tx, selection, reply)
                        .await
                        .map_err(ai::AiError::from)?;
                serde_json::to_value(suggestion).map_err(|_| ai::AiError::StorageFailed)?
            }
            Command::ReadAnalysis(ReadAnalysis { chapter_id, page }) => {
                let target = chapter_id
                    .as_deref()
                    .or_else(|| {
                        context
                            .as_ref()
                            .and_then(|context| context.chapter_id.as_deref())
                    })
                    .ok_or(ai::AiError::InvalidRequest)?;
                return crate::chapter_analysis::inspect(&tx, &session.project_id, target, page)
                    .await
                    .map_err(|error| ToolFailure::from(ai::AiError::from(error)));
            }
            command => {
                tx.commit().await?;
                return self
                    .read_project_tool(call, command, session.project_id, run)
                    .await;
            }
        };
        // The approved intent and its tool receipt survive a crash together.
        ai::tools::complete(
            &tx,
            &self.lease,
            &call.message_id,
            &call.id,
            output.clone(),
            false,
            None,
        )
        .await?;
        ai::runs::commit(tx, &self.lease).await?;
        Ok(output)
    }

    async fn read_project_tool(
        &self,
        call: Call,
        command: Command,
        project_id: String,
        run: ai_run::Model,
    ) -> Result<Value, ToolFailure> {
        let permit = self
            .workers
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| ProjectError::Cancelled)?;
        let db = self.db.clone();
        let root = self.root.clone();
        let token = self.token.clone();
        let accepted_input = call.input.clone();
        let prepared = tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            if token.is_cancelled() {
                return Err(ProjectError::Cancelled);
            }
            let record =
                tauri::async_runtime::block_on(project::store::read(&db, &root, &project_id))?;
            if record.document.project.revision != run.base_revision as u32
                || serde_json::to_value(hashes(&record))
                    .map_err(|_| ProjectError::InvalidProject)?
                    != run.source_hashes
            {
                return Err(ProjectError::Conflict);
            }
            match command {
                Command::RequestInput(_) => Err(ProjectError::InvalidProject),
                Command::FinishSplitting(FinishSplitting { plan }) => {
                    let action = match plan {
                        SplittingPlan::Rules { rules } => ProposalAction::Rules(rules),
                        SplittingPlan::Boundaries { corrections } => {
                            ProposalAction::Boundaries(corrections)
                        }
                    };
                    propose_for_call(&record, action, accepted_input, &token)
                        .map(|prepared| ToolValue::Proposal(Box::new(prepared)))
                }
                Command::CompareRules(CompareRules { variants }) => {
                    serde_json::to_value(compare_rules(&record, variants, &token)?)
                        .map(ToolValue::Read)
                        .map_err(|_| ProjectError::InvalidProject)
                }
                command => read::inspect(&record, &token, command).map(ToolValue::Read),
            }
        })
        .await
        .map_err(|_| ProjectError::ReadFailed)??;
        if self.token.is_cancelled() {
            return Err(ProjectError::Cancelled.into());
        }
        match prepared {
            ToolValue::Read(value) => Ok(value),
            ToolValue::Proposal(proposed) => {
                splitting::publish(&self.db, &self.lease, &call.message_id, &call.id, *proposed)
                    .await
                    .map_err(ToolFailure::from)
            }
        }
    }
}
enum ToolValue {
    Read(Value),
    Proposal(Box<PreparedProposal>),
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ai::{
            dispatch::{ECS_CALL, EcsCall},
            output::Output,
            test_support::request,
        },
        database::entity::{analysis_input, analysis_version},
        llm::test_support::{Fixture, configured},
        novel_import::splitting::{
            store,
            test_support::{fixture_saved, tool_context},
        },
        project::test_support::fixture,
    };
    use sea_orm::{PaginatorTrait, sea_query::Expr};
    use std::{path::Path, time::Duration};
    use tokio::sync::Notify;

    #[tokio::test]
    async fn project_assistant_publishes_unadopted_candidates_with_original_optional_arguments() {
        for (name, args) in [
            (
                "finish_splitting",
                json!({"plan":{"kind":"rules","rules":crate::project::detection::builtin()}}),
            ),
            (
                "finish_splitting",
                json!({"plan":{"kind":"boundaries","corrections":[{"sourceId":"source","line":0,"include":true}]}}),
            ),
        ] {
            let (root, db, state, lease) = fixture_saved().await;
            let tools = tool_context(root.path(), &db, &lease);
            tools
                .dispatch
                .begin("assistant", "call", name, args.clone())
                .await
                .unwrap();
            let output = tools.run_tool(name, args.clone()).await.unwrap();
            let output = output.as_json().unwrap();
            assert_ne!(output["ok"], false, "{output}");
            let id = output["proposal_id"].as_str().unwrap();
            let candidate = store::query(&db, id).await.unwrap();
            assert_eq!(candidate.status, store::ProposalStatus::Pending);
            let after = project::store::read(&db, root.path(), "project")
                .await
                .unwrap();
            assert_eq!(
                after.document.project.revision,
                state.document.project.revision
            );
            let page = ai::history_page(&db, lease.session_id(), None, 20)
                .await
                .unwrap();
            assert_eq!(page.session.budget.tool_calls, 1);
            let fact = page
                .messages
                .iter()
                .flat_map(|m| m.parts.parts())
                .find_map(|p| {
                    if let ai::messages::MessagePart::Tool { input, .. } = p {
                        Some(input)
                    } else {
                        None
                    }
                })
                .unwrap();
            assert_eq!(fact, &args);
        }
    }
    #[tokio::test]
    async fn casting_catalog_preload_runs_off_thread_without_holding_sqlite_writer() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let (root, db, _, lease) = fixture_saved().await;
        let mut tools = tool_context(root.path(), &db, &lease);
        let worker_db = db.clone();
        let async_thread = std::thread::current().id();
        let off_thread = Arc::new(AtomicBool::new(false));
        let observed = off_thread.clone();
        tools.catalog = Some(Arc::new(move || {
            observed.store(
                std::thread::current().id() != async_thread,
                Ordering::SeqCst,
            );
            // A separate write would time out if acceptance already held the writer.
            let write = tauri::async_runtime::block_on(tokio::time::timeout(
                std::time::Duration::from_secs(1),
                crate::database::entity::project::Entity::update_many()
                    .col_expr(
                        crate::database::entity::project::Column::UpdatedAt,
                        Expr::col(crate::database::entity::project::Column::UpdatedAt),
                    )
                    .exec(&worker_db),
            ));
            match write {
                Ok(Ok(_)) => Ok(crate::voice_binding::CatalogSnapshot {
                    library: vec![],
                    presets: vec![],
                }),
                _ => Err(crate::voice_binding::BindingError::ReadFailed),
            }
        }));
        let output = ai::output::Output::new(db.clone(), lease.clone());
        output.start(1).await.unwrap();
        tools
            .dispatch
            .begin(
                &output.id().await.unwrap(),
                "cast",
                "cast_voices",
                json!({}),
            )
            .await
            .unwrap();
        let accepted = tools.run_tool("cast_voices", json!({})).await.unwrap();
        assert_eq!(
            accepted.as_json().unwrap()["error"],
            "configuration_unavailable"
        );
        assert!(
            crate::database::entity::casting_input::Entity::find_by_id(lease.run_id())
                .one(&db)
                .await
                .unwrap()
                .is_some()
        );
        assert!(off_thread.load(Ordering::SeqCst));
        let page = ai::history_page(&db, lease.session_id(), None, 20)
            .await
            .unwrap();
        assert_eq!(page.session.budget.tool_calls, 1);
    }

    async fn session(
        db: &DatabaseConnection,
        kind: &str,
        chapter: Option<&str>,
    ) -> ai::SessionInfo {
        ai::create_session(
            db,
            ai::CreateSession {
                id: uuid::Uuid::new_v4().to_string(),
                project_id: "project".into(),
                chapter_id: chapter.map(String::from),
                task_kind: kind.into(),
                title: kind.into(),
            },
        )
        .await
        .unwrap()
    }

    async fn assistant(db: &DatabaseConnection, root: &Path, endpoint: &str) -> WorkspaceTools {
        let session = session(db, "project_assistant", None).await;
        let (_settings, llm, selection, revision) = configured(endpoint);
        let connection = llm.acquire_for_run(&selection).unwrap();
        let mut req = request(&session);
        req.configuration.selection = selection;
        req.configuration.revision = revision;
        req.workspace_context = Some(ai::WorkspaceContext {
            action: ai::WorkspaceAction::Auto,
            chapter_id: Some("chapter".into()),
            analysis_base_revision: None,
            selection: None,
        });
        let run = ai::start_run(db, req, None).await.unwrap();
        assert_eq!(
            run.workspace_context.unwrap().analysis_base_revision,
            Some(0)
        );
        let lease = ai::runs::claim(db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let mut tools = tool_context(root, db, &lease);
        let mut model = connection.model.clone();
        model.context_window = Some(16_384);
        tools.model = Some(ai::tasks::Model {
            client: crate::llm::configured_model(&connection, None, None).unwrap(),
            generation: crate::chapter_analysis::Generation {
                model,
                completion_options: connection.completion_options_with(None).unwrap(),
            },
        });
        Output::new(db.clone(), lease).start(1).await.unwrap();
        tools
    }

    async fn analyze(tools: &WorkspaceTools, position: &str, delegated: bool) -> Value {
        let mut tools = tools.clone();
        tools.dispatch = tools.dispatch.for_conversation();
        let output = Output::resume(tools.db.clone(), tools.lease.clone())
            .await
            .unwrap();
        let args = json!({"chapter_id": "chapter"});
        ECS_CALL
            .scope(
                EcsCall {
                    position: position.into(),
                    delegated,
                },
                async {
                    // A direct call left running in the journal must recover its domain result.
                    assert!(
                        tools
                            .dispatch
                            .begin_or_replay(
                                &output.id().await.unwrap(),
                                position,
                                "analyze_chapter",
                                args.clone()
                            )
                            .await
                            .unwrap()
                            .is_none()
                    );
                    tools
                        .run_tool("analyze_chapter", args)
                        .await
                        .unwrap()
                        .as_json()
                        .unwrap()
                        .clone()
                },
            )
            .await
    }

    #[tokio::test]
    async fn direct_admission_excludes_delegated_analysis_across_roots() {
        overlapping_chapter(false).await;
    }

    #[tokio::test]
    async fn delegated_admission_excludes_direct_analysis_across_roots() {
        overlapping_chapter(true).await;
    }

    #[tokio::test]
    async fn native_analysis_reserves_the_chapter_from_queue_through_cancellation() {
        let (root, db, book) = fixture().await;
        project::store::save(&db, root.path(), &book, None)
            .await
            .unwrap();
        let a = request(&session(&db, "chapter_analysis", Some("chapter")).await);
        let b = request(&session(&db, "chapter_analysis", Some("chapter")).await);
        let discussion = request(&session(&db, "chapter_analysis", Some("chapter")).await);
        let (first, second) = tokio::join!(
            ai::start_analysis_run(&db, a.clone()),
            ai::start_analysis_run(&db, b.clone()),
        );
        let (winner, pending) = match (first, second) {
            (Ok(run), Err(ai::AiError::Conflict)) => (run, b),
            (Err(ai::AiError::Conflict), Ok(run)) => (run, a),
            results => panic!("expected exactly one admission: {results:?}"),
        };
        ai::start_run(&db, discussion, None).await.unwrap();
        let lease = ai::runs::claim(&db, &winner.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        let cancelled = ai::runs::cancel(&db, &winner.id).await.unwrap();
        assert_eq!(cancelled.status, ai::RunStatus::Cancelling);
        assert_eq!(
            ai::start_analysis_run(&db, pending.clone())
                .await
                .unwrap_err(),
            ai::AiError::Conflict
        );
        ai::runs::finish(
            &db,
            &lease,
            ai::RunStatus::Cancelled,
            Some(ai::RunFailure::Cancelled),
        )
        .await
        .unwrap();
        ai::start_analysis_run(&db, pending).await.unwrap();
    }

    async fn overlapping_chapter(delegated_first: bool) {
        let (root, db, book) = fixture().await;
        project::store::save(&db, root.path(), &book, None)
            .await
            .unwrap();
        let started = Arc::new(Notify::new());
        let observed = started.clone();
        let (release, gate) = std::sync::mpsc::channel();
        let provider = Fixture::new(move |index, _, body| {
            if index == 0 {
                observed.notify_one();
                gate.recv_timeout(Duration::from_secs(20)).unwrap();
            }
            (200, crate::chapter_analysis::fixture_response(body, index))
        });
        let other_provider =
            Fixture::new(|_, _, _| (401, json!({"error":{"message":"unexpected request"}})));
        let first = assistant(&db, root.path(), &provider.endpoint).await;
        let second = assistant(&db, root.path(), &other_provider.endpoint).await;
        let native = request(&session(&db, "chapter_analysis", Some("chapter")).await);

        let competing = async {
            tokio::time::timeout(Duration::from_secs(15), started.notified())
                .await
                .unwrap();
            assert_eq!(
                analyze(&first, "same-root", !delegated_first).await["error"],
                "conflict"
            );
            for delegated in [!delegated_first, delegated_first] {
                let position = if delegated { "child" } else { "direct" };
                assert_eq!(
                    analyze(&second, position, delegated).await["error"],
                    "conflict"
                );
            }
            assert_eq!(
                ai::start_analysis_run(&db, native.clone())
                    .await
                    .unwrap_err(),
                ai::AiError::Conflict
            );
            let frozen = analysis_input::Entity::find()
                .one(&db)
                .await
                .unwrap()
                .unwrap();
            let parent = ai_run::Entity::find_by_id(first.lease.run_id())
                .one(&db)
                .await
                .unwrap()
                .unwrap();
            assert_eq!(frozen.content["configuration"], parent.configuration);
            release.send(()).unwrap();
        };
        let (published, ()) = tokio::join!(analyze(&first, "accepted", delegated_first), competing);
        assert_eq!(published["kind"], "chapter_analysis", "{published}");
        let replay = if delegated_first {
            "another-child"
        } else {
            "accepted"
        };
        assert_eq!(analyze(&first, replay, delegated_first).await, published);
        ai::runs::finish(&db, &first.lease, ai::RunStatus::Succeeded, None)
            .await
            .unwrap();

        // No competing admission remains, but this root still holds revision zero.
        for delegated in [false, true] {
            let position = if delegated {
                "stale-child"
            } else {
                "stale-direct"
            };
            assert_eq!(
                analyze(&second, position, delegated).await["error"],
                "conflict"
            );
        }
        assert_eq!(
            analysis_version::Entity::find().count(&db).await.unwrap(),
            1
        );
        assert_eq!(analysis_input::Entity::find().count(&db).await.unwrap(), 1);
        let next = ai::start_analysis_run(&db, native.clone()).await.unwrap();
        assert_eq!(
            ai::start_analysis_run(&db, native).await.unwrap().id,
            next.id
        );
    }
}
