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
            let target = professional::Acceptance {
                tx: &tx,
                lease: &self.lease,
                project_id: &session.project_id,
                run: &run,
                context: context.as_ref().ok_or(ai::AiError::InvalidRequest)?,
            }
            .freeze(&call, workflow, casting_catalog)
            .await?;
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
    use crate::novel_import::splitting::{
        store,
        test_support::{fixture_saved, tool_context},
    };
    use sea_orm::sea_query::Expr;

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
}
