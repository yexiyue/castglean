//! Attribution ownership, retries and fenced writes. Callers never create a conversation.
use super::{input, types::AnalysisError};
use crate::{
    ai::{
        AiError, Configuration, RunFailure, RunStatus, budget::Ledger, messages::ResultReference,
        runs,
    },
    database::entity::analysis_job::{self as job, Column as Col, Entity, Model},
};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction,
    EntityTrait, QueryFilter, QuerySelect, Set, TransactionTrait,
    sea_query::{Expr, ExprTrait},
};

pub(crate) enum Origin<'a> {
    Assistant { run: &'a str, call: Option<&'a str> },
    Batch(&'a str),
}

/// Boundary between the callers and the durable job record.
pub(crate) struct Ticket {
    pub id: String,
    pub status: RunStatus,
    pub result: Option<ResultReference>,
}

impl TryFrom<Model> for Ticket {
    type Error = AiError;
    fn try_from(row: Model) -> Result<Self, Self::Error> {
        Ok(Self {
            id: row.id,
            status: RunStatus::parse(&row.status)?,
            result: row
                .result
                .map(serde_json::from_value)
                .transpose()
                .map_err(|_| AiError::StorageFailed)?,
        })
    }
}

pub(crate) async fn for_chapter(
    db: &impl ConnectionTrait,
    run: &str,
    chapter: &str,
) -> Result<Option<Ticket>, AiError> {
    saved_job(db, run, chapter)
        .await?
        .map(Ticket::try_from)
        .transpose()
}

async fn saved_job(
    db: &impl ConnectionTrait,
    run: &str,
    chapter: &str,
) -> Result<Option<Model>, AiError> {
    Ok(Entity::find()
        .filter(Col::ParentRunId.eq(run))
        .filter(Col::ChapterId.eq(chapter))
        .one(db)
        .await?)
}

/// The caller already holds the SQLite writer slot for the project or parent run.
pub(crate) async fn admit(
    tx: &DatabaseTransaction,
    project: &str,
    chapter: &str,
    origin: Origin<'_>,
    configuration: Configuration,
    retry_of: Option<&str>,
) -> Result<Ticket, AiError> {
    let (run, call, batch, previous) = match origin {
        Origin::Assistant { run, call } => {
            if let Some(saved) = saved_job(tx, run, chapter).await? {
                if saved.project_id != project
                    || (saved.call_id.as_deref() != call && saved.result.is_none())
                {
                    return Err(AiError::Conflict);
                }
                return saved.try_into();
            }
            let previous = match retry_of {
                Some(old) => saved_job(tx, old, chapter).await?,
                None => None,
            };
            (
                Some(run.to_owned()),
                call.map(str::to_owned),
                None,
                previous,
            )
        }
        Origin::Batch(batch) => {
            let prior = if let Some(id) = retry_of {
                Entity::find_by_id(id)
                    .filter(Col::BatchId.eq(batch))
                    .filter(Col::ChapterId.eq(chapter))
                    .one(tx)
                    .await?
            } else {
                None
            };
            let previous = if let Some(row) = prior.filter(|row| row.result.is_none()) {
                let frozen = input::read(tx, &row.id).await?;
                if frozen.configuration != configuration {
                    None
                } else {
                    match super::store::check_dependencies(tx, &frozen.dependencies, true).await {
                        Ok(()) => Some(row),
                        Err(AnalysisError::Conflict | AnalysisError::SourceChanged) => None,
                        Err(error) => return Err(error.into()),
                    }
                }
            } else {
                None
            };
            (None, None, Some(batch.to_owned()), previous)
        }
    };
    if Entity::find()
        .filter(Col::ProjectId.eq(project))
        .filter(Col::ChapterId.eq(chapter))
        .filter(Col::Status.is_in(["queued", "running", "cancelling"]))
        .one(tx)
        .await?
        .is_some()
    {
        return Err(AiError::Conflict);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let resume = previous
        .as_ref()
        .filter(|row| row.result.is_none())
        .map(|row| row.id.as_str());
    input::freeze(tx, project, chapter, &id, configuration, resume).await?;
    let result = previous.and_then(|row| row.result);
    let now = crate::timestamp::unix_seconds();
    job::ActiveModel {
        id: Set(id),
        project_id: Set(project.into()),
        chapter_id: Set(chapter.into()),
        parent_run_id: Set(run),
        call_id: Set(call),
        batch_id: Set(batch),
        status: Set(if result.is_some() {
            "succeeded"
        } else {
            "queued"
        }
        .into()),
        generation: Set(0),
        dispatch_after: Set(0),
        budget: Set(serde_json::json!(Ledger::new(Default::default()))),
        checkpoint: Set(None),
        finished_at: Set(result.is_some().then(|| now.clone())),
        created_at: Set(now),
        result: Set(result),
        failure: Set(None),
    }
    .insert(tx)
    .await?
    .try_into()
}

#[derive(Clone)]
pub(crate) struct Job {
    id: String,
    project_id: String,
    generation: i64,
    parent: Option<runs::Lease>,
    direct: bool,
}

impl Job {
    pub(super) fn id(&self) -> &str {
        &self.id
    }

    pub(super) fn generation(&self) -> i64 {
        self.generation
    }

    #[cfg(test)]
    pub(super) fn parent(&self) -> &runs::Lease {
        self.parent
            .as_ref()
            .expect("expected an assistant-owned job")
    }

    pub(crate) async fn claim(
        db: &DatabaseConnection,
        id: &str,
        parent: Option<&runs::Lease>,
    ) -> Result<Self, AiError> {
        let tx = db.begin().await?;
        if let Some(lease) = parent {
            runs::lock(&tx, lease, false).await?;
        }
        let owner = match parent {
            Some(lease) => Col::ParentRunId.eq(lease.run_id()),
            None => Col::ParentRunId.is_null(),
        };
        let count = Entity::update_many()
            .col_expr(Col::Status, Expr::value("running"))
            .col_expr(Col::Failure, Expr::value(Option::<serde_json::Value>::None))
            .col_expr(Col::Generation, Expr::col(Col::Generation).add(1))
            .col_expr(Col::FinishedAt, Expr::value(Option::<String>::None))
            .filter(Col::Id.eq(id))
            .filter(owner)
            .filter(Col::Status.eq("queued"))
            .exec(&tx)
            .await?;
        if count.rows_affected != 1 {
            return Err(AiError::Conflict);
        }
        let row = Entity::find_by_id(id)
            .one(&tx)
            .await?
            .ok_or(AiError::NotFound)?;
        tx.commit().await?;
        Ok(Self {
            id: row.id,
            project_id: row.project_id,
            generation: row.generation,
            parent: parent.cloned(),
            direct: row.call_id.is_none(),
        })
    }

    /// Only the explicit shortcut owns the assistant stream. Tool calls return a receipt.
    pub(super) fn stream_owner(&self) -> Option<&runs::Lease> {
        self.parent.as_ref().filter(|_| self.direct)
    }

    pub(super) async fn lock(&self, tx: &DatabaseTransaction) -> Result<(), AiError> {
        if let Some(lease) = &self.parent {
            runs::lock(tx, lease, false).await?;
        }
        let updated = Entity::update_many()
            .col_expr(Col::Generation, Expr::col(Col::Generation))
            .filter(Col::Id.eq(&self.id))
            .filter(Col::Status.eq("running"))
            .filter(Col::Generation.eq(self.generation))
            .exec(tx)
            .await?;
        if updated.rows_affected != 1 {
            return Err(AiError::Conflict);
        }
        Ok(())
    }

    pub(super) async fn checkpoint(
        &self,
        tx: &DatabaseTransaction,
        value: serde_json::Value,
    ) -> Result<(), AiError> {
        self.lock(tx).await?;
        Entity::update_many()
            .col_expr(Col::Checkpoint, Expr::value(value))
            .filter(Col::Id.eq(&self.id))
            .exec(tx)
            .await?;
        Ok(())
    }

    pub(super) async fn publish(
        &self,
        tx: DatabaseTransaction,
        reference: ResultReference,
    ) -> Result<(), AiError> {
        self.lock(&tx).await?;
        Entity::update_many()
            .col_expr(Col::Status, Expr::value("succeeded"))
            .col_expr(Col::Result, Expr::value(serde_json::json!(reference)))
            .col_expr(
                Col::FinishedAt,
                Expr::value(crate::timestamp::unix_seconds()),
            )
            .filter(Col::Id.eq(&self.id))
            .exec(&tx)
            .await?;
        if let Some(lease) = &self.parent {
            crate::ai::output::Output::commit_result(tx, lease, reference).await?;
        } else {
            tx.commit().await?;
        }
        Ok(())
    }

    async fn closing_transaction(
        &self,
        db: &DatabaseConnection,
    ) -> Result<DatabaseTransaction, AiError> {
        let tx = db.begin().await?;
        if let Some(parent) = &self.parent {
            runs::lock(&tx, parent, true).await?;
        }
        Ok(tx)
    }

    async fn request_cancel(&self, db: &DatabaseConnection) -> Result<(), AiError> {
        let tx = self.closing_transaction(db).await?;
        Entity::update_many()
            .col_expr(Col::Status, Expr::value("cancelling"))
            .filter(Col::Id.eq(&self.id))
            .filter(Col::Generation.eq(self.generation))
            .filter(Col::Status.eq("running"))
            .exec(&tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    pub(crate) async fn fail(
        &self,
        db: &DatabaseConnection,
        failure: RunFailure,
    ) -> Result<(), AiError> {
        let tx = self.closing_transaction(db).await?;
        let status = if failure == RunFailure::Cancelled {
            "cancelled"
        } else {
            "failed"
        };
        Entity::update_many()
            .col_expr(Col::Failure, Expr::value(serde_json::json!(failure)))
            .col_expr(
                Col::Status,
                Expr::case(Col::Status.eq("cancelling"), "cancelled")
                    .finally(status)
                    .into(),
            )
            .col_expr(
                Col::FinishedAt,
                Expr::value(crate::timestamp::unix_seconds()),
            )
            .filter(Col::Id.eq(&self.id))
            .filter(Col::Generation.eq(self.generation))
            .filter(Col::Status.is_in(["running", "cancelling"]))
            .exec(&tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }
}

/// Read the terminal reason in the same snapshot as the status. Polling a
/// running chapter must not deserialize its checkpoint or budget ledger.
pub(crate) async fn batch_status(
    db: &impl ConnectionTrait,
    batch: &str,
    id: &str,
) -> Result<(RunStatus, Option<RunFailure>), AiError> {
    let (status, failure) = Entity::find_by_id(id)
        .select_only()
        .columns([Col::Status, Col::Failure])
        .filter(Col::BatchId.eq(batch))
        .into_tuple::<(String, Option<serde_json::Value>)>()
        .one(db)
        .await?
        .ok_or(AiError::NotFound)?;
    let status = RunStatus::parse(&status)?;
    let failure = if status == RunStatus::Failed {
        failure
            .map(serde_json::from_value)
            .transpose()
            .map_err(|_| AiError::StorageFailed)?
    } else {
        None
    };
    Ok((status, failure))
}

pub(crate) async fn cancel_batch(
    db: &DatabaseConnection,
    batch: &str,
    id: &str,
) -> Result<bool, AiError> {
    let updated = Entity::update_many()
        .col_expr(
            Col::Status,
            Expr::case(Col::Status.eq("queued"), "cancelled")
                .finally("cancelling")
                .into(),
        )
        .col_expr(
            Col::FinishedAt,
            Expr::case(Col::Status.eq("queued"), crate::timestamp::unix_seconds())
                .finally(Option::<String>::None)
                .into(),
        )
        .filter(Col::BatchId.eq(batch))
        .filter(Col::Id.eq(id))
        .filter(Col::Status.is_in(["queued", "running", "cancelling"]))
        .exec(db)
        .await?;
    Ok(updated.rows_affected == 1)
}

async fn transition_active(
    db: &impl ConnectionTrait,
    owner: Expr,
    status: RunStatus,
) -> Result<(), AiError> {
    Entity::update_many()
        .col_expr(Col::Status, Expr::value(status.storage_key()?))
        .col_expr(
            Col::FinishedAt,
            Expr::value((status != RunStatus::Queued).then(crate::timestamp::unix_seconds)),
        )
        .filter(owner)
        .filter(Col::Status.is_in(["running", "queued", "cancelling"]))
        .exec(db)
        .await?;
    Ok(())
}

/// A released assistant lease must never leave a chapter reserved.
pub(crate) async fn close_parent(tx: &impl ConnectionTrait, id: &str) -> Result<(), AiError> {
    transition_active(tx, Col::ParentRunId.eq(id), RunStatus::Cancelled).await
}

pub(crate) async fn interrupt_batch_jobs(db: &impl ConnectionTrait) -> Result<(), AiError> {
    transition_active(db, Col::BatchId.is_not_null(), RunStatus::Interrupted).await
}

mod accounting;
mod worker;
pub(crate) use worker::{run, run_for_assistant};

pub(crate) async fn configuration(
    db: &impl ConnectionTrait,
    id: &str,
) -> Result<Configuration, AiError> {
    Ok(input::read(db, id).await?.configuration)
}
pub(crate) use super::input::frozen_source;

/// A recoverable Rig turn retains its chapter reservations. Its old claims are fenced.
pub(crate) async fn interrupt_parent(
    tx: &DatabaseTransaction,
    run: &str,
    recoverable: bool,
) -> Result<(), AiError> {
    let next = if recoverable {
        RunStatus::Queued
    } else {
        RunStatus::Interrupted
    };
    transition_active(tx, Col::ParentRunId.eq(run), next).await
}
