//! Tool adapters validate workspace scope. All execution belongs to the chapter service.
use super::{ToolFailure, WorkspaceTools, professional::Acceptance};
use crate::{
    ai::{self, AiError, dispatch::Call, messages::ResultReference},
    chapter_analysis::jobs::{self, Origin, Ticket},
};
use futures_util::{StreamExt, stream};
use sea_orm::TransactionTrait;
use serde_json::{Value, json};
use std::collections::BTreeSet;

type ChapterAdmission = (String, Result<Ticket, AiError>);

impl Acceptance<'_> {
    pub(super) async fn analysis(&self, call: &Call, target: &str) -> Result<Ticket, AiError> {
        if let Some(saved) = jobs::for_chapter(self.tx, self.run.id.as_str(), target).await?
            && saved.result.is_some()
        {
            return Ok(saved);
        }
        let prior = self.retried_run().await?;
        // Even a replay needs a receipt under this run for the next retry.
        self.verify_revision().await?;
        if self.context.chapter_id.as_deref() == Some(target)
            && let Some(base) = self.context.analysis_base_revision
            && crate::chapter_analysis::analysis_state(self.tx, self.project_id, target)
                .await?
                .map_or(0, |state| state.revision as u32)
                != base
        {
            let previous = prior.as_ref().ok_or(AiError::Conflict)?;
            if jobs::for_chapter(self.tx, &previous.id, target)
                .await?
                .is_none_or(|job| job.result.is_none())
            {
                return Err(AiError::Conflict);
            }
        }
        jobs::admit(
            self.tx,
            self.project_id,
            target,
            Origin::Assistant {
                run: &self.run.id,
                call: Some(&call.id),
            },
            serde_json::from_value(self.run.configuration.clone())
                .map_err(|_| AiError::StorageFailed)?,
            prior.as_ref().map(|run| run.id.as_str()),
        )
        .await
    }

    pub(super) async fn chapters(
        &self,
        call: &Call,
        ids: &[String],
    ) -> Result<Vec<ChapterAdmission>, ToolFailure> {
        if !(1..=8).contains(&ids.len()) || ids.iter().collect::<BTreeSet<_>>().len() != ids.len() {
            return Err(ToolFailure::InvalidArguments);
        }
        let mut jobs = Vec::with_capacity(ids.len());
        for id in ids {
            let job = self.analysis(call, id).await;
            if let Err(AiError::StorageFailed) = job {
                return Err(AiError::StorageFailed.into());
            }
            jobs.push((id.clone(), job));
        }
        Ok(jobs)
    }
}
impl WorkspaceTools {
    async fn run_analysis(&self, job: Ticket) -> Result<ResultReference, ToolFailure> {
        let model = self.model.clone().ok_or(AiError::InvalidRequest)?;
        let result = jobs::run_for_assistant(
            self.app.as_ref(),
            &self.db,
            &self.root,
            &self.lease,
            job,
            model,
            &self.token,
        )
        .await?;
        #[cfg(test)]
        if std::env::var_os("CASTGLEAN_CRASH_AFTER_DOMAIN_PUBLICATION").is_some() {
            std::process::exit(78);
        }
        Ok(result)
    }

    pub(super) async fn analyze_many(
        &self,
        jobs: Vec<ChapterAdmission>,
    ) -> Result<Value, ToolFailure> {
        let chapters = stream::iter(jobs)
            .map(|(chapter, job)| async move {
                let result = match job {
                    Ok(job) => self.run_analysis(job).await,
                    Err(error) => Err(error.into()),
                };
                match result {
                    Ok(reference) => json!({"chapter_id":chapter,"result":reference}),
                    Err(error) => json!({"chapter_id":chapter,"error":error.to_string()}),
                }
            })
            .buffered(4)
            .collect::<Vec<_>>()
            .await;
        Ok(json!({"chapters":chapters}))
    }

    pub(super) async fn analyze_one(&self, call: &Call, job: Ticket) -> Result<Value, ToolFailure> {
        let reference = self.run_analysis(job).await?;
        let value = json!(reference);
        let tx = self.db.begin().await?;
        ai::tools::complete(
            &tx,
            &self.lease,
            &call.message_id,
            &call.id,
            value.clone(),
            false,
            Some(reference),
        )
        .await?;
        ai::runs::commit(tx, &self.lease).await?;
        Ok(value)
    }
}
