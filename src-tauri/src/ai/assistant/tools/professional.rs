//! Freeze one input per domain workflow and return its authoritative host result.
use super::{ToolFailure, WorkspaceTools, arguments::Command};
use crate::{
    ai::{
        self, AiError, RunFailure, WorkspaceContext,
        dispatch::Call,
        messages::{MessagePart, ResultReference},
        output::Output,
        runs::Lease,
        tasks::Execution,
    },
    database::entity::{ai_message, ai_run, project},
    voice_binding::CatalogSnapshot,
};
use sea_orm::{
    ColumnTrait, DatabaseConnection, DatabaseTransaction, EntityTrait, QueryFilter, sea_query::Expr,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(super) enum Workflow<'a> {
    Cast(Option<&'a str>),
    Listen(Option<u32>),
}

impl<'a> Workflow<'a> {
    pub(super) fn from_command(command: &'a Command) -> Option<Self> {
        match command {
            Command::CastVoices(args) => Some(Self::Cast(args.requirements.as_deref())),
            Command::ListenToChapter(args) => Some(Self::Listen(args.chapter_count)),
            _ => None,
        }
    }
}

pub(super) enum Frozen {
    Cast,
    Listen(u32),
    Published(ResultReference),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Intents {
    format_version: u32,
    cast: Option<String>,
    listen: Option<(String, u32)>,
}

impl Intents {
    fn read(run: &ai_run::Model) -> Result<Self, AiError> {
        let Some(value) = &run.tool_intents else {
            return Ok(Self {
                format_version: 2,
                cast: None,
                listen: None,
            });
        };
        let intents: Self = Self::deserialize(value).map_err(|_| AiError::StorageFailed)?;
        if intents.format_version != 2 {
            return Err(AiError::StorageFailed);
        }
        Ok(intents)
    }

    pub(super) async fn read_run(db: &DatabaseConnection, id: &str) -> Result<Self, AiError> {
        Self::read(
            &ai_run::Entity::find_by_id(id)
                .one(db)
                .await?
                .ok_or(AiError::NotFound)?,
        )
    }

    pub(super) fn owns_cast(&self, id: &str) -> bool {
        self.cast.as_deref() == Some(id)
    }
}

pub(super) struct Acceptance<'a> {
    pub tx: &'a DatabaseTransaction,
    pub lease: &'a Lease,
    pub project_id: &'a str,
    pub run: &'a ai_run::Model,
    pub context: &'a WorkspaceContext,
}

impl Acceptance<'_> {
    pub(super) async fn freeze(
        &self,
        call: &Call,
        workflow: Workflow<'_>,
        catalog: Option<Result<CatalogSnapshot, AiError>>,
    ) -> Result<Frozen, ToolFailure> {
        let mut intents = Intents::read(self.run)?;
        let installed = match workflow {
            Workflow::Cast(_) => intents.cast.as_ref().map(|id| (id, Frozen::Cast)),
            Workflow::Listen(_) => intents
                .listen
                .as_ref()
                .map(|(id, target)| (id, Frozen::Listen(*target))),
        };
        if let Some((id, frozen)) = installed {
            if id != &call.id {
                return Err(AiError::Conflict.into());
            }
            let previous = self.retry_input(call, &workflow).await?;
            return Ok(previous
                .and_then(|(_, result)| result)
                .map_or(frozen, Frozen::Published));
        }
        self.verify_revision().await?;
        let previous = self.retry_input(call, &workflow).await?;
        let resume = previous.as_ref().map(|(id, _)| id.as_str());

        let frozen = match workflow {
            Workflow::Cast(requirements) => {
                intents.cast = Some(call.id.clone());
                if let Some((_, Some(result))) = previous {
                    Frozen::Published(result)
                } else {
                    self.cast(requirements, catalog, resume).await?;
                    Frozen::Cast
                }
            }
            Workflow::Listen(count) => {
                let target = self.listen(count).await?;
                intents.listen = Some((call.id.clone(), target));
                Frozen::Listen(target)
            }
        };
        ai_run::Entity::update_many()
            .col_expr(
                ai_run::Column::ToolIntents,
                Expr::value(serde_json::to_value(intents).map_err(|_| AiError::StorageFailed)?),
            )
            .filter(ai_run::Column::Id.eq(self.lease.run_id()))
            .exec(self.tx)
            .await?;
        Ok(frozen)
    }

    pub(super) async fn retried_run(&self) -> Result<Option<ai_run::Model>, AiError> {
        let Some(previous) = &self.run.retry_of else {
            return Ok(None);
        };
        let Some(prior) = ai_run::Entity::find_by_id(previous).one(self.tx).await? else {
            return Err(AiError::StorageFailed);
        };
        if prior.session_id != self.run.session_id
            || prior.trigger_message_id != self.run.trigger_message_id
            || !matches!(
                prior.status.as_str(),
                "failed" | "interrupted" | "cancelled"
            )
        {
            return Ok(None);
        }
        Ok(Some(prior))
    }

    async fn retry_input(
        &self,
        call: &Call,
        workflow: &Workflow<'_>,
    ) -> Result<Option<(String, Option<ResultReference>)>, AiError> {
        let Some(prior) = self.retried_run().await? else {
            return Ok(None);
        };
        let previous = &prior.id;
        let intents = Intents::read(&prior)?;
        let (id, kind) = match workflow {
            Workflow::Cast(_) => (intents.cast, "casting_suggestion"),
            Workflow::Listen(_) => return Ok(None),
        };
        let Some(id) = id else {
            return Ok(None);
        };
        let reply = ai_message::Entity::find()
            .filter(ai_message::Column::RunId.eq(previous))
            .filter(ai_message::Column::Role.eq("assistant"))
            .one(self.tx)
            .await?
            .ok_or(AiError::StorageFailed)?;
        if !reply.parts.parts().iter().any(|part| {
            matches!(part, MessagePart::Tool { id: saved, input, .. } if *saved == id && *input == call.input)
        }) {
            return Ok(None);
        }
        let reference = reply.parts.parts().iter().find_map(|part| match part {
            MessagePart::Result { reference } if reference.kind == kind => Some(reference.clone()),
            _ => None,
        });
        Ok(Some((prior.id, reference)))
    }

    pub(super) async fn verify_revision(&self) -> Result<(), AiError> {
        let project = project::Entity::find_by_id(self.project_id)
            .one(self.tx)
            .await?
            .ok_or(AiError::NotFound)?;
        if project.revision != self.run.base_revision {
            return Err(AiError::Conflict);
        }
        Ok(())
    }

    async fn listen(&self, count: Option<u32>) -> Result<u32, ToolFailure> {
        self.context
            .chapter_id
            .as_ref()
            .ok_or(AiError::InvalidRequest)?;
        let message = ai::history::trigger_text(
            self.tx,
            self.lease.session_id(),
            &self.run.trigger_message_id,
        )
        .await?;
        let count = ai::listening::tool_chapter_count(&message, count)
            .map_err(|_| ToolFailure::InvalidArguments)?;
        Ok(count.unwrap_or(1))
    }

    async fn cast(
        &self,
        requirements: Option<&str>,
        catalog: Option<Result<CatalogSnapshot, AiError>>,
        resume: Option<&str>,
    ) -> Result<(), ToolFailure> {
        if requirements.is_some_and(|text| text.trim().is_empty() || text.chars().count() > 2048) {
            return Err(ToolFailure::InvalidArguments);
        }
        if crate::database::entity::casting_input::Entity::find_by_id(self.lease.run_id())
            .one(self.tx)
            .await?
            .is_some()
        {
            return Err(AiError::Conflict.into());
        }
        let catalog = if resume.is_some() {
            None
        } else {
            Some(catalog.ok_or(ToolFailure::NotOffered)??)
        };
        crate::voice_binding::suggest::freeze(
            self.tx,
            self.project_id,
            self.lease.run_id(),
            catalog,
            resume,
            requirements.unwrap_or(""),
            self.context.audition.as_ref(),
        )
        .await
        .map_err(|_| AiError::InvalidRequest)?;
        Ok(())
    }
}

impl WorkspaceTools {
    pub(super) async fn run_workflow(
        &self,
        project: &str,
        context: &WorkspaceContext,
        target: Frozen,
    ) -> Result<Value, ToolFailure> {
        self.workflow_result(project, context, target)
            .await
            .map_err(ToolFailure::from)
    }

    async fn workflow_result(
        &self,
        project: &str,
        context: &WorkspaceContext,
        target: Frozen,
    ) -> Result<Value, RunFailure> {
        let model = self
            .model
            .clone()
            .ok_or(RunFailure::ConfigurationUnavailable)?;
        let execution = Execution {
            #[cfg(test)]
            experiment: self.experiment.clone(),
            db: &self.db,
            root: &self.root,
            lease: &self.lease,
            token: &self.token,
            workers: std::sync::Arc::clone(&self.workers),
            catalog: self.catalog.clone(),
            app: self.app.as_ref(),
        };
        let output = Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        match target {
            Frozen::Cast => {}
            Frozen::Listen(count) => {
                let chapter = context
                    .chapter_id
                    .as_deref()
                    .ok_or(RunFailure::InvalidResponse)?;
                return execution.listen(project, chapter, count).await;
            }
            Frozen::Published(reference) => {
                output
                    .result(reference.clone())
                    .await
                    .map_err(|_| RunFailure::StorageFailed)?;
                return Ok(json!(reference));
            }
        };
        if let Some(outcome) = self.casting_outcome(&output).await? {
            return Ok(outcome);
        }
        execution.casting(model).await?;
        #[cfg(test)]
        if std::env::var_os("CASTGLEAN_CRASH_AFTER_DOMAIN_PUBLICATION").is_some() {
            std::process::exit(78);
        }
        self.casting_outcome(&output)
            .await?
            .ok_or(RunFailure::InvalidResponse)
    }

    async fn casting_outcome(&self, output: &Output) -> Result<Option<Value>, RunFailure> {
        if let Some(reference) = output
            .domain_result("casting_suggestion")
            .await
            .map_err(|_| RunFailure::StorageFailed)?
        {
            return Ok(Some(json!(reference)));
        }
        let pending = ai::interrupts::pending(&self.db, self.lease.session_id())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        let waiting = pending.iter().any(|row| {
            row.run_id == self.lease.run_id()
                && row.request["reason"]
                    == crate::voice_binding::suggest::auditions::APPROVAL_REASON
        });
        Ok(waiting.then(|| json!({"status":"waiting"})))
    }
}
