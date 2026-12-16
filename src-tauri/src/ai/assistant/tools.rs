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
                Some(provider) => {
                    let result = tauri::async_runtime::spawn_blocking(move || provider())
                        .await
                        .map_err(|_| ai::AiError::StorageFailed)
                        .and_then(|catalog| catalog.map_err(|_| ai::AiError::StorageFailed));
                    Some(match (result, &self.app) {
                        (Ok(catalog), Some(app)) => Ok(catalog.for_casting(app).await),
                        (other, _) => other,
                    })
                }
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
        if session.task_kind != "project_assistant" {
            return Err(ai::AiError::InvalidRequest.into());
        }
        let context = run
            .workspace_context
            .as_ref()
            .ok_or(ai::AiError::InvalidRequest)?;
        let context = <ai::WorkspaceContext as serde::Deserialize>::deserialize(context)
            .map_err(|_| ai::AiError::StorageFailed)?;
        let scope = Scope::for_workspace(&context);
        let selection = matches!(command, Command::SuggestSelectionAttribution(_));
        if (scope == Scope::Selection) != selection {
            return Err(ToolFailure::NotOffered);
        }
        let acceptance = professional::Acceptance {
            tx: &tx,
            lease: &self.lease,
            project_id: &session.project_id,
            run: &run,
            context: &context,
        };
        match &command {
            Command::AnalyzeChapter(args) => {
                let chapter = match (args.chapter_id.as_deref(), call.delegated) {
                    (Some(id), _) => id,
                    (None, false) => context
                        .chapter_id
                        .as_deref()
                        .ok_or(ToolFailure::InvalidArguments)?,
                    (None, true) => return Err(ToolFailure::InvalidArguments),
                };
                let job = acceptance.analysis(&call, chapter).await?;
                ai::runs::commit(tx, &self.lease).await?;
                return self.analyze_one(&call, job).await;
            }
            Command::AnalyzeChapters(args) => {
                if call.delegated {
                    return Err(ToolFailure::InvalidArguments);
                }
                let jobs = acceptance.chapters(&call, &args.chapter_ids).await?;
                ai::runs::commit(tx, &self.lease).await?;
                return self.analyze_many(jobs).await;
            }
            _ => {}
        }
        if let Some(workflow) = workflow {
            let target = acceptance.freeze(&call, workflow, casting_catalog).await?;
            ai::runs::commit(tx, &self.lease).await?;
            return self
                .run_workflow(&session.project_id, &context, target)
                .await;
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
                    .selection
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
                    .or(context.chapter_id.as_deref())
                    .ok_or(ai::AiError::InvalidRequest)?;
                return crate::chapter_analysis::inspect(&tx, &session.project_id, target, page)
                    .await
                    .map_err(|error| ToolFailure::from(ai::AiError::from(error)));
            }
            Command::SetNarrationStyle(args) => {
                let target = args
                    .chapter_id
                    .as_deref()
                    .or(context.chapter_id.as_deref())
                    .ok_or(ToolFailure::InvalidArguments)?
                    .to_owned();
                if args.edits.is_empty() || args.edits.len() > 20 {
                    return Err(ToolFailure::InvalidArguments);
                }
                let mut specs = Vec::with_capacity(args.edits.len());
                for edit in args.edits {
                    let spec = match (edit.segment_id, edit.start, edit.end, edit.line) {
                        (Some(id), None, None, None) if !id.trim().is_empty() => {
                            crate::chapter_audio::StyleTargetSpec::SegmentId(id)
                        }
                        (None, Some(start), Some(end), None) if start < end => {
                            crate::chapter_audio::StyleTargetSpec::Range(
                                crate::chapter_analysis::ByteRange { start, end },
                            )
                        }
                        (None, None, None, Some(line)) => {
                            crate::chapter_audio::StyleTargetSpec::Line(line)
                        }
                        _ => return Err(ToolFailure::InvalidArguments),
                    };
                    specs.push((spec, edit.style.into_cue()));
                }
                tx.commit().await?;
                return self
                    .apply_narration_style(&session.project_id, &target, specs)
                    .await;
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
        let accepted_input = call.input;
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

    async fn apply_narration_style(
        &self,
        project_id: &str,
        chapter_id: &str,
        specs: Vec<(
            crate::chapter_audio::StyleTargetSpec,
            Option<crate::chapter_audio::NarrationCue>,
        )>,
    ) -> Result<Value, ToolFailure> {
        if self.token.is_cancelled() {
            return Err(ProjectError::Cancelled.into());
        }
        let preferences_mode = self.app.as_ref().and_then(|app| {
            use tauri::Manager;
            app.state::<std::sync::Arc<crate::app_state::AppState>>()
                .book_audio(project_id, None)
                .ok()
                .and_then(|settings| settings.preferences.mode)
        });
        let prefer_multirole = crate::chapter_audio::resolve_audio_mode(preferences_mode, None)
            == crate::chapter_audio::ChapterAudioMode::MultiRole;
        let resolved = run_blocking_async("style_resolve_failed", {
            let db = self.db.clone();
            let root = self.root.clone();
            let project = project_id.to_owned();
            let chapter = chapter_id.to_owned();
            move || async move {
                crate::chapter_audio::resolve_narration_style_targets(
                    &db,
                    &root,
                    &project,
                    &chapter,
                    prefer_multirole,
                    &specs,
                )
                .await
            }
        })
        .await?;

        if self.token.is_cancelled() {
            return Err(ProjectError::Cancelled.into());
        }
        let report = if let Some(app) = &self.app {
            crate::chapter_audio::apply_narration_style(
                app, project_id, chapter_id, &resolved, None,
            )
            .await
            .map_err(|error| ToolFailure::Execution(format!("{error:?}")))?
        } else {
            let (_, overrides) = run_blocking_async("style_write_failed", {
                let db = self.db.clone();
                let root = self.root.clone();
                let project = project_id.to_owned();
                let chapter = chapter_id.to_owned();
                move || async move {
                    crate::chapter_analysis::set_narration_style_overrides(
                        &db, &root, &project, &chapter, &resolved,
                    )
                    .await
                }
            })
            .await?;
            crate::chapter_audio::StyleChangeReport::no_redo(
                overrides,
                crate::chapter_audio::StyleRedoOutcome::NoAdoptedAudio,
                Vec::new(),
            )
        };
        serde_json::to_value(report).map_err(|_| ai::AiError::StorageFailed.into())
    }
}

async fn run_blocking_async<T, E, F, Fut>(join_err: &'static str, op: F) -> Result<T, ToolFailure>
where
    T: Send + 'static,
    E: std::fmt::Debug + Send + 'static,
    F: FnOnce() -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<T, E>>,
{
    tauri::async_runtime::spawn_blocking(move || tauri::async_runtime::block_on(op()))
        .await
        .map_err(|_| ToolFailure::Execution(join_err.into()))?
        .map_err(|error| ToolFailure::Execution(format!("{error:?}")))
}
enum ToolValue {
    Read(Value),
    Proposal(Box<PreparedProposal>),
}
#[cfg(test)]
#[path = "tools_test.rs"]
mod tests;
