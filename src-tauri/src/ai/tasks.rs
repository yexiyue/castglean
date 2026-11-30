//! Host-owned professional tasks. Agents choose tools; the host owns phase transitions.
use super::{RunFailure, assistant::tools::WorkspaceTools, dispatch::ToolDispatch, runs::Lease};
use crate::database::entity::{ai_session, analysis_input};
use rig_core::{DynModel, operation::Completion};
use sea_orm::{DatabaseConnection, EntityTrait};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

pub(crate) async fn splitting_accepted(
    db: &DatabaseConnection,
    lease: &Lease,
) -> Result<bool, RunFailure> {
    let run = crate::database::entity::ai_run::Entity::find_by_id(lease.run_id())
        .one(db)
        .await
        .map_err(|_| RunFailure::StorageFailed)?
        .ok_or(RunFailure::StorageFailed)?;
    let context: Option<super::WorkspaceContext> = run
        .workspace_context
        .map(serde_json::from_value)
        .transpose()
        .map_err(|_| RunFailure::StorageFailed)?;
    Ok(context.is_some_and(|context| context.action == super::WorkspaceAction::Split))
}

pub(crate) struct Model {
    pub client: DynModel<Completion>,
    pub generation: crate::chapter_analysis::Generation,
}

pub(crate) struct Execution<'a> {
    #[cfg(test)]
    pub experiment: Option<Arc<super::efficiency::Experiment>>,
    pub db: &'a DatabaseConnection,
    pub root: &'a Path,
    pub lease: &'a Lease,
    pub token: &'a CancellationToken,
    pub workers: Arc<Semaphore>,
    /// Casting acceptance reads a fresh catalog lazily; absent in tests.
    pub catalog: Option<crate::voice_binding::CatalogProvider>,
    pub app: Option<&'a tauri::AppHandle>,
}
impl Execution<'_> {
    async fn analysis_accepted(&self) -> Result<bool, RunFailure> {
        analysis_input::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map(|input| input.is_some())
            .map_err(|_| RunFailure::StorageFailed)
    }

    async fn casting_accepted(&self) -> Result<bool, RunFailure> {
        crate::database::entity::casting_input::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map(|input| input.is_some())
            .map_err(|_| RunFailure::StorageFailed)
    }

    pub(super) async fn attribution(&self, model: Model) -> Result<(), RunFailure> {
        crate::chapter_analysis::execute(
            self.db,
            self.root,
            self.lease,
            model.client,
            model.generation.model.context_window,
            model.generation.model.max_output_tokens,
            Some(model.generation),
            self.token,
        )
        .await
    }

    async fn casting(&self, model: Model) -> Result<(), RunFailure> {
        crate::voice_binding::suggest::execute(
            self.app,
            self.db,
            self.root,
            self.lease,
            model.client,
            model.generation.model.max_output_tokens,
            self.token,
        )
        .await
    }

    async fn run_model(&self, model: &Model, splitting: bool) -> Result<(), RunFailure> {
        let lease = self.lease;
        let tools = WorkspaceTools {
            #[cfg(test)]
            experiment: self.experiment.clone(),
            catalog: self.catalog.clone(),
            db: self.db.clone(),
            root: self.root.into(),
            lease: lease.clone(),
            dispatch: ToolDispatch::new(self.db.clone(), lease.clone()),
            token: self.token.clone(),
            workers: self.workers.clone(),
        };
        let respond = || {
            super::assistant::execute(
                tools.clone(),
                model.client.clone(),
                model.generation.model.max_output_tokens,
                model.generation.model.context_window,
            )
        };
        let stage = async {
            if splitting {
                super::split_execution::execute(self.db, self.root, lease, respond).await
            } else {
                respond().await
            }
        };
        tokio::select! {
            biased;
            () = self.token.cancelled() => Err(RunFailure::Cancelled),
            result = tokio::time::timeout(Duration::from_secs(600), stage) =>
                result.unwrap_or(Err(RunFailure::Timeout)),
        }
    }

    pub(crate) async fn execute(self, model: Model) -> Result<(), RunFailure> {
        let session = ai_session::Entity::find_by_id(self.lease.session_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        if session.protocol_version != 1
            || !matches!(
                session.task_kind.as_str(),
                "chapter_splitting" | "chapter_analysis" | "project_assistant"
            )
        {
            return Err(RunFailure::ToolFailed);
        }
        let run = crate::database::entity::ai_run::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        let recovering_conversation = session.task_kind == "project_assistant"
            && super::runs::can_resume_agent(&run).map_err(|_| RunFailure::StorageFailed)?;
        let context: Option<super::WorkspaceContext> = run
            .workspace_context
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| RunFailure::StorageFailed)?;
        if session.task_kind == "project_assistant"
            && context
                .as_ref()
                .is_some_and(|context| context.action == super::WorkspaceAction::Compact)
        {
            return super::assistant::compaction::Compactor {
                db: self.db,
                lease: self.lease,
                model: &model.client,
                token: self.token,
                window: model.generation.model.context_window,
                #[cfg(test)]
                probe: None,
            }
            .manual()
            .await;
        }
        if !recovering_conversation {
            if let Some(target) = context.as_ref().filter(|ctx| {
                matches!(
                    ctx.action,
                    super::WorkspaceAction::Listen | super::WorkspaceAction::ListenRange { .. }
                )
            }) {
                return self.listen(&session.project_id, target, model).await;
            }
            if session.task_kind == "chapter_analysis" || self.analysis_accepted().await? {
                return self.attribution(model).await;
            }
            if self.casting_accepted().await? {
                return self.casting(model).await;
            }
        }
        let was_splitting =
            !recovering_conversation && splitting_accepted(self.db, self.lease).await?;
        self.run_model(
            &model,
            session.task_kind == "chapter_splitting" || was_splitting,
        )
        .await?;
        let current = crate::database::entity::ai_run::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .and_then(|row| row.workspace_context)
            .map(serde_json::from_value::<super::WorkspaceContext>)
            .transpose()
            .map_err(|_| RunFailure::StorageFailed)?;
        if let Some(target) = current.as_ref().filter(|ctx| {
            matches!(
                ctx.action,
                super::WorkspaceAction::Listen | super::WorkspaceAction::ListenRange { .. }
            )
        }) {
            self.listen(&session.project_id, target, model).await
        } else if session.task_kind == "project_assistant" && self.analysis_accepted().await? {
            self.attribution(model).await
        } else if self.casting_accepted().await? {
            self.casting(model).await
        } else if !was_splitting && splitting_accepted(self.db, self.lease).await? {
            self.run_model(&model, true).await
        } else {
            Ok(())
        }
    }
}
