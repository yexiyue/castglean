//! Freeze one input per domain workflow and return its authoritative host result.
use super::{ToolFailure, WorkspaceTools, arguments::Command};
use crate::{
    ai::{
        self, AiError, RunFailure, WorkspaceAction, WorkspaceContext,
        dispatch::Call,
        messages::{MessagePart, ResultReference},
        output::Output,
        runs::Lease,
        tasks::Execution,
    },
    database::entity::{ai_message, ai_run, analysis_input, project},
    voice_binding::CatalogSnapshot,
};
use sea_orm::{
    ColumnTrait, DatabaseConnection, DatabaseTransaction, EntityTrait, PaginatorTrait, QueryFilter,
    sea_query::Expr,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(super) enum Workflow<'a> {
    Analyze(Option<&'a str>),
    Cast(Option<&'a str>),
    Listen(Option<u32>),
}

impl<'a> Workflow<'a> {
    pub(super) fn from_command(command: &'a Command) -> Option<Self> {
        match command {
            Command::AnalyzeChapter(args) => Some(Self::Analyze(args.chapter_id.as_deref())),
            Command::CastVoices(args) => Some(Self::Cast(args.requirements.as_deref())),
            Command::ListenToChapter(args) => Some(Self::Listen(args.chapter_count)),
            _ => None,
        }
    }
}

pub(super) enum Frozen {
    Analyze,
    Cast,
    Listen(WorkspaceContext),
    Published(ResultReference),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Intents {
    format_version: u32,
    analyze: Option<String>,
    cast: Option<String>,
    listen: Option<(String, WorkspaceContext)>,
}

impl Intents {
    fn read(run: &ai_run::Model) -> Result<Self, AiError> {
        let Some(value) = &run.tool_intents else {
            return Ok(Self {
                format_version: 1,
                analyze: None,
                cast: None,
                listen: None,
            });
        };
        let intents: Self =
            serde_json::from_value(value.clone()).map_err(|_| AiError::StorageFailed)?;
        if intents.format_version != 1 {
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
            Workflow::Analyze(_) => intents.analyze.as_ref().map(|id| (id, Frozen::Analyze)),
            Workflow::Cast(_) => intents.cast.as_ref().map(|id| (id, Frozen::Cast)),
            Workflow::Listen(_) => intents
                .listen
                .as_ref()
                .map(|(id, target)| (id, Frozen::Listen(target.clone()))),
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
        let existing = previous.as_ref().and_then(|(_, result)| result.as_ref());
        let frozen = match workflow {
            Workflow::Analyze(chapter) => {
                let target = chapter
                    .or(self.context.chapter_id.as_deref())
                    .ok_or(AiError::InvalidRequest)?;
                intents.analyze = Some(call.id.clone());
                if let Some(result) = existing {
                    Frozen::Published(result.clone())
                } else {
                    self.check_analysis_target(target, call).await?;
                    self.freeze_chapter(target, resume).await?;
                    Frozen::Analyze
                }
            }
            Workflow::Cast(requirements) => {
                intents.cast = Some(call.id.clone());
                if let Some(result) = existing {
                    Frozen::Published(result.clone())
                } else {
                    self.cast(requirements, catalog, resume).await?;
                    Frozen::Cast
                }
            }
            Workflow::Listen(count) => {
                let target = self.listen(count).await?;
                intents.listen = Some((call.id.clone(), target.clone()));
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

    async fn retry_input(
        &self,
        call: &Call,
        workflow: &Workflow<'_>,
    ) -> Result<Option<(String, Option<ResultReference>)>, AiError> {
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
        let intents = Intents::read(&prior)?;
        let (id, kind) = match workflow {
            Workflow::Analyze(_) => (intents.analyze, "chapter_analysis"),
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

    async fn verify_revision(&self) -> Result<(), AiError> {
        let project = project::Entity::find_by_id(self.project_id)
            .one(self.tx)
            .await?
            .ok_or(AiError::NotFound)?;
        if project.revision != self.run.base_revision {
            return Err(AiError::Conflict);
        }
        Ok(())
    }

    async fn freeze_chapter(&self, target: &str, resume: Option<&str>) -> Result<(), AiError> {
        crate::chapter_analysis::freeze_input(
            self.tx,
            self.project_id,
            target,
            self.lease.run_id(),
            serde_json::from_value(self.run.configuration.clone())
                .map_err(|_| AiError::StorageFailed)?,
            true,
            resume,
        )
        .await
    }

    async fn listen(&self, count: Option<u32>) -> Result<WorkspaceContext, ToolFailure> {
        let mut context = self.context.clone();
        if context.chapter_id.is_none() {
            return Err(AiError::InvalidRequest.into());
        }
        let message = ai::history::trigger_text(
            self.tx,
            self.lease.session_id(),
            &self.run.trigger_message_id,
        )
        .await?;
        let count = ai::listening::tool_chapter_count(&message, count)
            .map_err(|_| ToolFailure::InvalidArguments)?;
        context.action = WorkspaceAction::ListenRange {
            count: count.unwrap_or(1),
        };
        Ok(context)
    }

    pub(super) async fn check_analysis_target(
        &self,
        target: &str,
        call: &Call,
    ) -> Result<(), AiError> {
        let child = super::analysis::chapter_session(self.lease.run_id(), target)?;
        if analysis_input::Entity::find_by_id(child)
            .count(self.tx)
            .await?
            != 0
        {
            // The child replays its original run or publication. A direct call
            // would instead create another analysis under the root's identity.
            return if call.delegated {
                Ok(())
            } else {
                Err(AiError::Conflict)
            };
        }
        if !call.delegated
            && analysis_input::Entity::find_by_id(self.lease.run_id())
                .count(self.tx)
                .await?
                != 0
        {
            return Err(AiError::Conflict);
        }
        if self.context.chapter_id.as_deref() == Some(target)
            && let Some(base) = self.context.analysis_base_revision
            && crate::chapter_analysis::analysis_state(self.tx, self.project_id, target)
                .await?
                .map_or(0, |state| state.revision as u32)
                != base
        {
            return Err(AiError::Conflict);
        }
        Ok(())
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
        target: Frozen,
    ) -> Result<Value, ToolFailure> {
        self.workflow_result(project, target)
            .await
            .map_err(ToolFailure::from)
    }

    async fn workflow_result(&self, project: &str, target: Frozen) -> Result<Value, RunFailure> {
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
            workers: self.workers.clone(),
            catalog: self.catalog.clone(),
            app: self.app.as_ref(),
        };
        let output = Output::resume(self.db.clone(), self.lease.clone())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        let (kind, casting) = match target {
            Frozen::Analyze => ("chapter_analysis", false),
            Frozen::Cast => ("casting_suggestion", true),
            Frozen::Listen(context) => return execution.listen(project, &context, model).await,
            Frozen::Published(reference) => {
                output
                    .result(reference.clone())
                    .await
                    .map_err(|_| RunFailure::StorageFailed)?;
                return Ok(json!(reference));
            }
        };
        if let Some(reference) = output
            .domain_result(kind)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
        {
            return Ok(json!(reference));
        }
        if casting && self.waiting_for_casting_approval().await? {
            return Ok(json!({"status":"waiting"}));
        }
        if casting {
            execution.casting(model).await?;
        } else {
            execution.attribution(model).await?;
        }
        #[cfg(test)]
        if std::env::var_os("CASTGLEAN_CRASH_AFTER_DOMAIN_PUBLICATION").is_some() {
            std::process::exit(78);
        }
        if let Some(reference) = output
            .domain_result(kind)
            .await
            .map_err(|_| RunFailure::StorageFailed)?
        {
            return Ok(json!(reference));
        }
        if casting && self.waiting_for_casting_approval().await? {
            return Ok(json!({"status":"waiting"}));
        }
        Err(RunFailure::InvalidResponse)
    }
    async fn waiting_for_casting_approval(&self) -> Result<bool, RunFailure> {
        let pending = ai::interrupts::pending(&self.db, self.lease.session_id())
            .await
            .map_err(|_| RunFailure::StorageFailed)?;
        Ok(pending.iter().any(|row| {
            row.run_id == self.lease.run_id()
                && row.request["reason"]
                    == crate::voice_binding::suggest::auditions::APPROVAL_REASON
        }))
    }
}
