//! Host-owned professional tasks. Agents choose tools; the host owns phase transitions.
use super::{RunFailure, assistant::tools::WorkspaceTools, dispatch::ToolDispatch, runs::Lease};
use crate::database::entity::{ai_run, ai_session};
use rig_core::{DynModel, operation::Completion};
use sea_orm::{DatabaseConnection, EntityTrait};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

#[derive(Clone)]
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

    pub(super) async fn casting(&self, model: Model) -> Result<(), RunFailure> {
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

    async fn run_model(&self, model: Model) -> Result<(), RunFailure> {
        let tools = WorkspaceTools {
            model: Some(model.clone()),
            app: self.app.cloned(),
            #[cfg(test)]
            experiment: self.experiment.clone(),
            catalog: self.catalog.clone(),
            db: self.db.clone(),
            root: self.root.into(),
            lease: self.lease.clone(),
            dispatch: ToolDispatch::new(self.db.clone(), self.lease.clone()),
            token: self.token.clone(),
            workers: self.workers.clone(),
        };
        let stage = super::assistant::execute(
            tools,
            model.client,
            model.generation.model.max_output_tokens,
            model.generation.model.context_window,
        );
        tokio::pin!(stage);
        tokio::select! {
            result = &mut stage => result,
            () = tokio::time::sleep(Duration::from_secs(600)) => {
                self.token.cancel();
                let _ = stage.await;
                Err(RunFailure::Timeout)
            }
        }
    }

    async fn continue_casting(&self, model: Model, run: &ai_run::Model) -> Result<(), RunFailure> {
        use crate::voice_binding::suggest::auditions::approval_for_run;
        if approval_for_run(self.db, &run.id, &run.session_id)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .is_none()
        {
            return self.casting(model).await;
        }
        super::runs::mark_runtime_started(self.db, self.lease)
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        let output = super::output::Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        if output
            .domain_result("casting_suggestion")
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .is_none()
        {
            if super::interrupts::pending(self.db, &run.session_id)
                .await
                .map_err(|_| RunFailure::StorageFailed)?
                .iter()
                .any(|row| row.run_id == run.id)
            {
                return Ok(());
            }
            self.casting(model.clone()).await?;
            if output
                .domain_result("casting_suggestion")
                .await
                .map_err(|_| RunFailure::StorageFailed)?
                .is_none()
            {
                return Ok(());
            }
        }
        self.run_model(model).await
    }

    pub(crate) async fn execute(self, model: Model) -> Result<(), RunFailure> {
        let session = ai_session::Entity::find_by_id(self.lease.session_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        if session.protocol_version != super::PROTOCOL_VERSION {
            return Err(RunFailure::ToolFailed);
        }
        match session.task_kind.as_str() {
            "chapter_analysis" => return self.attribution(model).await,
            "project_assistant" => {}
            _ => return Err(RunFailure::ToolFailed),
        }
        let run = ai_run::Entity::find_by_id(self.lease.run_id())
            .one(self.db)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
            .ok_or(RunFailure::StorageFailed)?;
        let context: super::WorkspaceContext = serde_json::from_value(
            run.workspace_context
                .clone()
                .ok_or(RunFailure::InvalidResponse)?,
        )
        .map_err(|_| RunFailure::StorageFailed)?;
        match context.action {
            super::WorkspaceAction::Listen | super::WorkspaceAction::ListenRange { .. } => self
                .listen(&session.project_id, &context, model)
                .await
                .map(|_| ()),
            super::WorkspaceAction::Analyze => self.attribution(model).await,
            super::WorkspaceAction::Cast => self.continue_casting(model, &run).await,
            _ => self.run_model(model).await,
        }
    }
}
