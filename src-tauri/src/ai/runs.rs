//! Leased execution writes. All mutations verify run ownership in the same transaction.
use super::{
    budget::{Charge, Ledger},
    types::{decode, encode},
    *,
};
use crate::database::entity::{ai_message, ai_run, ai_session};
use sea_orm::sea_query::{Expr, ExprTrait};
use sea_orm::{
    ActiveModelTrait, ColumnTrait, ConnectionTrait, DatabaseConnection, DatabaseTransaction,
    EntityTrait, IntoActiveModel, QueryFilter, QueryOrder, Set, TransactionTrait,
};

#[derive(Debug, Clone)]
pub(crate) struct Lease {
    run_id: String,
    session_id: String,
    owner: String,
    generation: i64,
    stream: Option<std::sync::Arc<super::stream::Hub>>,
}
impl Lease {
    pub(crate) fn with_stream(mut self, stream: std::sync::Arc<super::stream::Hub>) -> Self {
        self.stream = Some(stream);
        self
    }

    async fn published(&self) {
        if let Some(stream) = &self.stream {
            let _ = stream.publish(&self.session_id).await;
        }
    }
    pub(crate) fn run_id(&self) -> &str {
        &self.run_id
    }
    pub(crate) fn session_id(&self) -> &str {
        &self.session_id
    }
    pub(crate) fn generation(&self) -> i64 {
        self.generation
    }
}

pub(crate) async fn claim(
    db: &DatabaseConnection,
    run_id: &str,
    owner: &str,
) -> Result<Option<Lease>, AiError> {
    if uuid::Uuid::parse_str(owner).is_err() {
        return Err(AiError::InvalidRequest);
    }
    let existing = ai_run::Entity::find_by_id(run_id)
        .one(db)
        .await?
        .ok_or(AiError::NotFound)?;
    match super::history::require_current(db, &existing.session_id).await {
        Ok(()) => {}
        Err(AiError::InvalidRequest) => return Ok(None),
        Err(error) => return Err(error),
    }
    let tx = db.begin().await?;
    let lease = claim_in(&tx, run_id, owner).await?;
    tx.commit().await?;
    Ok(lease)
}

pub(super) async fn claim_delegated(
    tx: &DatabaseTransaction,
    parent: &Lease,
    run_id: &str,
) -> Result<Option<Lease>, AiError> {
    lock(tx, parent, false).await?;
    claim_in(tx, run_id, &parent.owner).await
}

async fn claim_in(
    tx: &DatabaseTransaction,
    run_id: &str,
    owner: &str,
) -> Result<Option<Lease>, AiError> {
    let changed = ai_run::Entity::update_many()
        .col_expr(ai_run::Column::Status, Expr::value("running"))
        .col_expr(ai_run::Column::OwnerInstance, Expr::value(owner))
        .col_expr(
            ai_run::Column::Generation,
            Expr::col(ai_run::Column::Generation).add(1),
        )
        .filter(ai_run::Column::Id.eq(run_id))
        .filter(ai_run::Column::Status.eq("queued"))
        .filter(ai_run::Column::CancelRequested.eq(false))
        .filter(ai_run::Column::Generation.lt(i64::MAX))
        .exec(tx)
        .await?;
    if changed.rows_affected == 0 {
        return Ok(None);
    }
    let row = ai_run::Entity::find_by_id(run_id)
        .one(tx)
        .await?
        .ok_or(AiError::NotFound)?;
    bump(tx, &row.session_id).await?;
    Ok(Some(Lease {
        run_id: row.id,
        session_id: row.session_id,
        owner: owner.into(),
        generation: row.generation,
        stream: None,
    }))
}

/// A no-op conditional write gets SQLite's writer slot before loading state.
/// Callers may then combine budget, tool facts, checkpoints and business results.
pub(crate) async fn lock(
    tx: &impl ConnectionTrait,
    lease: &Lease,
    allow_cancelling: bool,
) -> Result<ai_run::Model, AiError> {
    let mut update = ai_run::Entity::update_many()
        .col_expr(
            ai_run::Column::Generation,
            Expr::col(ai_run::Column::Generation),
        )
        .filter(ai_run::Column::Id.eq(&lease.run_id))
        .filter(ai_run::Column::SessionId.eq(&lease.session_id))
        .filter(ai_run::Column::OwnerInstance.eq(&lease.owner))
        .filter(ai_run::Column::Generation.eq(lease.generation));
    if allow_cancelling {
        update = update.filter(ai_run::Column::Status.is_in(["running", "cancelling"]));
    } else {
        update = update
            .filter(ai_run::Column::Status.eq("running"))
            .filter(ai_run::Column::CancelRequested.eq(false));
    }
    if update.exec(tx).await?.rows_affected != 1 {
        return Err(AiError::Conflict);
    }
    ai_run::Entity::find_by_id(&lease.run_id)
        .one(tx)
        .await?
        .ok_or(AiError::NotFound)
}

pub(crate) async fn bump(tx: &impl ConnectionTrait, session: &str) -> Result<(), AiError> {
    let changed = ai_session::Entity::update_many()
        .col_expr(
            ai_session::Column::NextSequence,
            Expr::col(ai_session::Column::NextSequence).add(1),
        )
        .col_expr(
            ai_session::Column::UpdatedAt,
            Expr::value(crate::timestamp::unix_seconds()),
        )
        .filter(ai_session::Column::Id.eq(session))
        .filter(ai_session::Column::NextSequence.lt(i64::from(u32::MAX)))
        .exec(tx)
        .await?;
    if changed.rows_affected != 1 {
        return Err(AiError::StorageFailed);
    }
    Ok(())
}

pub(crate) async fn charge(
    tx: &impl ConnectionTrait,
    lease: &Lease,
    charge: Charge,
) -> Result<Budget, AiError> {
    let row = lock(tx, lease, false).await?;
    let mut ledger: Ledger = decode(row.budget)?;
    let session = ai_session::Entity::find_by_id(&lease.session_id)
        .one(tx)
        .await?
        .ok_or(AiError::NotFound)?;
    if decode::<Budget>(session.budget)? != ledger.total()? {
        return Err(AiError::Conflict);
    }
    let total = ledger.charge(charge)?;
    ai_run::Entity::update_many()
        .col_expr(ai_run::Column::Budget, Expr::value(encode(&ledger)?))
        .filter(ai_run::Column::Id.eq(&lease.run_id))
        .exec(tx)
        .await?;
    ai_session::Entity::update_many()
        .col_expr(ai_session::Column::Budget, Expr::value(encode(&total)?))
        .filter(ai_session::Column::Id.eq(&lease.session_id))
        .exec(tx)
        .await?;
    Ok(total)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum MessageState {
    Streaming,
    Complete,
}
impl MessageState {
    fn name(self) -> &'static str {
        match self {
            Self::Streaming => "streaming",
            Self::Complete => "complete",
        }
    }
}

/// `expected_version: None` inserts a server-owned assistant message. Updating an
/// existing message requires its exact version and the same leased run.
pub(crate) async fn message(
    tx: &impl ConnectionTrait,
    lease: &Lease,
    id: &str,
    expected_version: Option<u32>,
    parts: messages::MessageParts,
    state: MessageState,
) -> Result<(), AiError> {
    write_message(tx, lease, id, expected_version, parts, state, false).await
}

pub(super) async fn write_message(
    tx: &impl ConnectionTrait,
    lease: &Lease,
    id: &str,
    expected_version: Option<u32>,
    parts: messages::MessageParts,
    state: MessageState,
    allow_cancelling: bool,
) -> Result<(), AiError> {
    lock(tx, lease, allow_cancelling).await?;
    if id.is_empty() || id.len() > 128 {
        return Err(AiError::InvalidRequest);
    }
    if state == MessageState::Complete
        && parts.parts().iter().any(|part| {
            matches!(
                part,
                messages::MessagePart::Tool {
                    state: messages::ToolState::Running | messages::ToolState::Interrupted,
                    ..
                }
            )
        })
    {
        return Err(AiError::InvalidRequest);
    }
    let existing = ai_message::Entity::find_by_id(id).one(tx).await?;
    if let Some(existing) = existing {
        if existing.session_id != lease.session_id
            || existing.run_id.as_deref() != Some(&lease.run_id)
            || existing.role != "assistant"
            || Some(existing.version as u32) != expected_version
            || existing.version < 1
            || existing.status != "streaming"
        {
            return Err(AiError::Conflict);
        }
        let mut update = existing.into_active_model();
        let next = expected_version
            .ok_or(AiError::Conflict)?
            .checked_add(1)
            .and_then(|v| i32::try_from(v).ok())
            .ok_or(AiError::StorageFailed)?;
        update.parts = Set(parts);
        update.version = Set(next);
        update.status = Set(state.name().into());
        update.update(tx).await?;
    } else {
        if expected_version.is_some() {
            return Err(AiError::Conflict);
        }
        let last = ai_message::Entity::find()
            .filter(ai_message::Column::SessionId.eq(&lease.session_id))
            .order_by_desc(ai_message::Column::Ordinal)
            .one(tx)
            .await?;
        let ordinal = last.map_or(Ok(0), |m| {
            m.ordinal.checked_add(1).ok_or(AiError::StorageFailed)
        })?;
        ai_message::ActiveModel {
            id: Set(id.into()),
            session_id: Set(lease.session_id.clone()),
            run_id: Set(Some(lease.run_id.clone())),
            ordinal: Set(ordinal),
            role: Set("assistant".into()),
            version: Set(1),
            parts: Set(parts),
            status: Set(state.name().into()),
            usage: Set(None),
            created_at: Set(crate::timestamp::unix_seconds()),
        }
        .insert(tx)
        .await?;
    }
    Ok(())
}

pub(crate) async fn checkpoint(
    tx: &impl ConnectionTrait,
    lease: &Lease,
    checkpoint: serde_json::Value,
) -> Result<(), AiError> {
    lock(tx, lease, false).await?;
    ai_run::Entity::update_many()
        .col_expr(ai_run::Column::Checkpoint, Expr::value(checkpoint))
        .filter(ai_run::Column::Id.eq(&lease.run_id))
        .exec(tx)
        .await?;
    Ok(())
}

/// Publish one cursor for the entire use-case transaction, regardless of how
/// many message, budget, tool and candidate rows it changed.
pub(crate) async fn commit(tx: DatabaseTransaction, lease: &Lease) -> Result<(), AiError> {
    lock(&tx, lease, false).await?;
    commit_locked(tx, lease).await
}

/// Applies the cursor and publishes a transaction that already owns a run lease.
pub(super) async fn commit_locked(tx: DatabaseTransaction, lease: &Lease) -> Result<(), AiError> {
    bump(&tx, &lease.session_id).await?;
    tx.commit().await?;
    lease.published().await;
    Ok(())
}

pub(crate) async fn finish(
    db: &DatabaseConnection,
    lease: &Lease,
    status: RunStatus,
    error: Option<RunFailure>,
) -> Result<RunInfo, AiError> {
    if !matches!(
        status,
        RunStatus::WaitingForInput
            | RunStatus::Succeeded
            | RunStatus::Failed
            | RunStatus::Cancelled
    ) {
        return Err(AiError::InvalidRequest);
    }
    let tx = db.begin().await?;
    let row = lock(&tx, lease, true).await?;
    let pending_interrupts = super::interrupts::pending(&tx, lease.session_id()).await?;
    let status = if status == RunStatus::WaitingForInput && pending_interrupts.is_empty() {
        RunStatus::Succeeded
    } else {
        status
    };
    let cancelled = row.cancel_requested;
    let mut active = row.into_active_model();
    let (status, error) = if cancelled {
        (RunStatus::Cancelled, Some(RunFailure::Cancelled))
    } else {
        (status, error)
    };
    let status = encode(&status)?
        .as_str()
        .ok_or(AiError::InvalidRequest)?
        .to_owned();
    active.runtime_started = Set(false);
    active.status = Set(status);
    active.error = Set(error
        .map(|e| {
            encode(&e).and_then(|v| v.as_str().map(str::to_owned).ok_or(AiError::InvalidRequest))
        })
        .transpose()?);
    active.finished_at = Set(Some(crate::timestamp::unix_seconds()));
    let saved = active.update(&tx).await?;
    if matches!(saved.status.as_str(), "failed" | "cancelled") {
        super::interrupts::close(&tx, &lease.run_id).await?;
    }
    settle_messages(
        &tx,
        lease.run_id(),
        matches!(saved.status.as_str(), "succeeded" | "waiting_for_input"),
    )
    .await?;
    bump(&tx, &lease.session_id).await?;
    tx.commit().await?;
    lease.published().await;
    super::history::run_info(saved)
}

pub(crate) async fn cancel(db: &DatabaseConnection, run_id: &str) -> Result<RunInfo, AiError> {
    let tx = db.begin().await?;
    // Serialize against claim and finish before loading the current status.
    let changed = ai_run::Entity::update_many()
        .col_expr(
            ai_run::Column::Generation,
            Expr::col(ai_run::Column::Generation),
        )
        .filter(ai_run::Column::Id.eq(run_id))
        .exec(&tx)
        .await?;
    if changed.rows_affected != 1 {
        return Err(AiError::NotFound);
    }
    let row = ai_run::Entity::find_by_id(run_id)
        .one(&tx)
        .await?
        .ok_or(AiError::NotFound)?;
    cancel_in(tx, row).await
}

pub(super) async fn cancel_leased(
    db: &DatabaseConnection,
    lease: &Lease,
) -> Result<RunInfo, AiError> {
    let tx = db.begin().await?;
    let row = lock(&tx, lease, true).await?;
    cancel_in(tx, row).await
}

async fn cancel_in(tx: DatabaseTransaction, row: ai_run::Model) -> Result<RunInfo, AiError> {
    if !matches!(row.status.as_str(), "queued" | "running") {
        return super::history::run_info(row);
    }
    super::history::require_current(&tx, &row.session_id).await?;
    let session_id = row.session_id.clone();
    let queued = row.status == "queued";
    let recovered = row.runtime_started;
    let mut active = row.into_active_model();
    active.cancel_requested = Set(true);
    active.status = Set(if queued { "cancelled" } else { "cancelling" }.into());
    if queued {
        active.runtime_started = Set(false);
        active.finished_at = Set(Some(crate::timestamp::unix_seconds()));
    }
    let saved = active.update(&tx).await?;
    if queued && recovered {
        super::interrupts::close(&tx, &saved.id).await?;
        settle_messages(&tx, &saved.id, false).await?;
    }
    bump(&tx, &session_id).await?;
    tx.commit().await?;
    super::history::run_info(saved)
}

/// Closes unfinished effects in the same transaction that ends their run.
async fn settle_messages(
    tx: &impl ConnectionTrait,
    run_id: &str,
    success: bool,
) -> Result<(), AiError> {
    use messages::{MessagePart, ToolState};
    let rows = ai_message::Entity::find()
        .filter(ai_message::Column::RunId.eq(run_id))
        .filter(ai_message::Column::Role.eq("assistant"))
        .all(tx)
        .await?;
    for row in rows {
        let mut parts = row.parts.parts().to_vec();
        let mut changed = false;
        for part in &mut parts {
            match part {
                MessagePart::Tool { state, .. } if *state == ToolState::Running => {
                    *state = ToolState::Interrupted;
                    changed = true;
                }
                MessagePart::Subagent { task } if task.state == ToolState::Running => {
                    changed |= task.set_state(ToolState::Interrupted);
                }
                _ => {}
            }
        }
        let streaming = row.status == "streaming";
        if !streaming && !changed {
            continue;
        }
        let has_interrupted_tool = parts.iter().any(|part| {
            matches!(
                part,
                MessagePart::Tool {
                    state: ToolState::Interrupted,
                    ..
                }
            )
        });
        let version = row.version.checked_add(1).ok_or(AiError::StorageFailed)?;
        let mut message = row.into_active_model();
        if changed {
            message.parts =
                Set(messages::MessageParts::new(parts).map_err(|_| AiError::StorageFailed)?);
        }
        if streaming {
            let status = if success && !has_interrupted_tool {
                "complete"
            } else {
                "interrupted"
            };
            message.status = Set(status.into());
        }
        message.version = Set(version);
        message.update(tx).await?;
    }
    Ok(())
}

/// The Rig log owns continuation. This flag keeps the application job eligible
/// to reopen it until the model stage has returned to its domain owner.
pub(super) fn can_resume_agent(run: &ai_run::Model) -> bool {
    run.runtime_started
}

pub(super) async fn mark_runtime_started(
    db: &DatabaseConnection,
    lease: &Lease,
) -> Result<(), AiError> {
    let tx = db.begin().await?;
    lock(&tx, lease, false).await?;
    ai_run::Entity::update_many()
        .col_expr(ai_run::Column::RuntimeStarted, Expr::value(true))
        .filter(ai_run::Column::Id.eq(lease.run_id()))
        .exec(&tx)
        .await?;
    tx.commit().await?;
    Ok(())
}

pub(crate) async fn interrupt_previous(
    db: &DatabaseConnection,
    current_owner: &str,
) -> Result<(), AiError> {
    if uuid::Uuid::parse_str(current_owner).is_err() {
        return Err(AiError::InvalidRequest);
    }
    let tx = db.begin().await?;
    // A writer lock precedes the read to fence every old owner atomically.
    ai_run::Entity::update_many()
        .col_expr(
            ai_run::Column::Generation,
            Expr::col(ai_run::Column::Generation),
        )
        .filter(ai_run::Column::Status.is_in(["running", "cancelling"]))
        .filter(ai_run::Column::SessionId.in_subquery(super::history::current_sessions()))
        .exec(&tx)
        .await?;
    let rows = ai_run::Entity::find()
        .filter(ai_run::Column::Status.is_in(["running", "cancelling"]))
        .filter(ai_run::Column::SessionId.in_subquery(super::history::current_sessions()))
        .all(&tx)
        .await?;
    for row in rows {
        if row.owner_instance.as_deref() == Some(current_owner) {
            continue;
        }
        let run_id = row.id.clone();
        let session_id = row.session_id.clone();
        let recoverable =
            row.status == "running" && !row.cancel_requested && can_resume_agent(&row);
        let mut active = row.into_active_model();
        if recoverable {
            active.status = Set("queued".into());
            active.owner_instance = Set(None);
            active.dispatch_after = Set(0);
            active.dispatched_at = Set(None);
            active.update(&tx).await?;
            bump(&tx, &session_id).await?;
            continue;
        }
        active.runtime_started = Set(false);
        active.status = Set("interrupted".into());
        active.error = Set(Some("interrupted".into()));
        active.finished_at = Set(Some(crate::timestamp::unix_seconds()));
        active.update(&tx).await?;
        settle_messages(&tx, &run_id, false).await?;
        bump(&tx, &session_id).await?;
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::test_support::{fixture, request, sql};
    use super::*;
    use serde_json::json;

    async fn running(db: &DatabaseConnection, session: &SessionInfo) -> Lease {
        let run = super::super::service::start(db, request(session), None)
            .await
            .unwrap();
        claim(db, &run.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap()
    }
    fn text(value: &str) -> messages::MessageParts {
        messages::MessageParts::new(vec![messages::MessagePart::Text { text: value.into() }])
            .unwrap()
    }
    async fn account(
        db: &DatabaseConnection,
        lease: &Lease,
        value: Charge,
    ) -> Result<Budget, AiError> {
        let tx = db.begin().await?;
        let total = charge(&tx, lease, value).await?;
        commit(tx, lease).await?;
        Ok(total)
    }

    #[tokio::test]
    async fn repeated_delivery_has_one_owner_and_terminal_runs_cannot_be_claimed() {
        let (_root, db, session) = fixture().await;
        let run = super::super::service::start(&db, request(&session), None)
            .await
            .unwrap();
        let a = uuid::Uuid::new_v4().to_string();
        let b = uuid::Uuid::new_v4().to_string();
        let (one, two) = tokio::join!(claim(&db, &run.id, &a), claim(&db, &run.id, &b));
        let one = one.unwrap();
        let two = two.unwrap();
        assert_eq!(usize::from(one.is_some()) + usize::from(two.is_some()), 1);
        let lease = one.or(two).unwrap();
        finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        assert!(claim(&db, &run.id, &a).await.unwrap().is_none());
        assert!(matches!(
            finish(&db, &lease, RunStatus::Failed, None).await,
            Err(AiError::Conflict)
        ));
    }

    #[tokio::test]
    async fn generation_and_owner_fence_every_execution_write() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        ai_run::Entity::update_many()
            .col_expr(
                ai_run::Column::Generation,
                Expr::value(lease.generation + 1),
            )
            .filter(ai_run::Column::Id.eq(lease.run_id()))
            .exec(&db)
            .await
            .unwrap();
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            message(
                &tx,
                &lease,
                "message",
                None,
                text("late"),
                MessageState::Complete
            )
            .await,
            Err(AiError::Conflict)
        ));
        assert!(matches!(
            charge(&tx, &lease, Charge::Request { input_bytes: 1 }).await,
            Err(AiError::Conflict)
        ));
        assert!(matches!(
            checkpoint(&tx, &lease, json!({"step":"late"})).await,
            Err(AiError::Conflict)
        ));
        tx.rollback().await.unwrap();
        assert!(matches!(
            finish(&db, &lease, RunStatus::Succeeded, None).await,
            Err(AiError::Conflict)
        ));
        ai_run::Entity::update_many()
            .col_expr(ai_run::Column::Generation, Expr::value(lease.generation))
            .col_expr(
                ai_run::Column::OwnerInstance,
                Expr::value(uuid::Uuid::new_v4().to_string()),
            )
            .filter(ai_run::Column::Id.eq(lease.run_id()))
            .exec(&db)
            .await
            .unwrap();
        assert!(matches!(
            account(&db, &lease, Charge::ToolAttempt).await,
            Err(AiError::Conflict)
        ));
    }

    #[tokio::test]
    async fn queued_cancel_prevents_model_claim_and_running_cancel_rejects_late_results() {
        let (_root, db, session) = fixture().await;
        let run = super::super::service::start(&db, request(&session), None)
            .await
            .unwrap();
        assert_eq!(
            cancel(&db, &run.id).await.unwrap().status,
            RunStatus::Cancelled
        );
        assert!(
            claim(&db, &run.id, &uuid::Uuid::new_v4().to_string())
                .await
                .unwrap()
                .is_none()
        );
        let lease = running(&db, &session).await;
        assert_eq!(
            cancel(&db, lease.run_id()).await.unwrap().status,
            RunStatus::Cancelling
        );
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            message(
                &tx,
                &lease,
                "late",
                None,
                text("late success"),
                MessageState::Complete
            )
            .await,
            Err(AiError::Conflict)
        ));
        tx.rollback().await.unwrap();
        let stopped = finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap();
        assert_eq!(stopped.status, RunStatus::Cancelled);
        assert_eq!(
            cancel(&db, lease.run_id()).await.unwrap().status,
            RunStatus::Cancelled
        );
    }

    #[tokio::test]
    async fn messages_have_monotonic_versions_and_completed_facts_cannot_be_overwritten() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        let tx = db.begin().await.unwrap();
        message(
            &tx,
            &lease,
            "assistant",
            None,
            text("partial"),
            MessageState::Streaming,
        )
        .await
        .unwrap();
        commit(tx, &lease).await.unwrap();
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            message(
                &tx,
                &lease,
                "assistant",
                Some(9),
                text("stale"),
                MessageState::Complete
            )
            .await,
            Err(AiError::Conflict)
        ));
        tx.rollback().await.unwrap();
        let tx = db.begin().await.unwrap();
        message(
            &tx,
            &lease,
            "assistant",
            Some(1),
            text("done"),
            MessageState::Complete,
        )
        .await
        .unwrap();
        commit(tx, &lease).await.unwrap();
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            message(
                &tx,
                &lease,
                "assistant",
                Some(2),
                text("overwrite"),
                MessageState::Complete
            )
            .await,
            Err(AiError::Conflict)
        ));
        tx.rollback().await.unwrap();
        let page = super::super::history::page(&db, lease.session_id(), None, 10)
            .await
            .unwrap();
        assert_eq!(page.messages.len(), 2);
        assert_eq!(page.messages[1].version, 2);
        assert_eq!(page.messages[1].parts, text("done"));
    }

    #[tokio::test]
    async fn budget_counters_commit_without_an_audit_copy_and_survive_retry() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        account(&db, &lease, Charge::Request { input_bytes: 100 })
            .await
            .unwrap();
        account(&db, &lease, Charge::Wire { input_bytes: 140 })
            .await
            .unwrap();
        assert_eq!(
            account(&db, &lease, Charge::Wire { input_bytes: 140 })
                .await
                .unwrap()
                .input_bytes,
            140
        );
        account(&db, &lease, Charge::ToolAttempt).await.unwrap();
        let total = account(&db, &lease, Charge::ToolOutput { bytes: 50 })
            .await
            .unwrap();
        assert_eq!(
            total,
            Budget {
                requests: 1,
                input_bytes: 140,
                tool_calls: 1,
                tool_bytes: 50
            }
        );
        let total = account(&db, &lease, Charge::ToolOutput { bytes: 9000 })
            .await
            .unwrap();
        assert_eq!(total.tool_bytes, 9050);
        let saved = finish(&db, &lease, RunStatus::Failed, Some(RunFailure::ToolFailed))
            .await
            .unwrap();
        assert_eq!(saved.budget, total);
        let mut req = request(&session);
        req.trigger = Trigger::Retry {
            run_id: lease.run_id().into(),
        };
        let retried = super::super::service::start(&db, req, None).await.unwrap();
        assert_eq!(retried.budget, total);
        let lease = claim(&db, &retried.id, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            account(&db, &lease, Charge::Request { input_bytes: 10 })
                .await
                .unwrap()
                .requests,
            2
        );
    }

    #[tokio::test]
    async fn failed_business_transaction_rolls_back_messages_and_counters_together() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        let tx = db.begin().await.unwrap();
        charge(&tx, &lease, Charge::ToolAttempt).await.unwrap();
        message(
            &tx,
            &lease,
            "proposal-result",
            None,
            text("candidate exists"),
            MessageState::Complete,
        )
        .await
        .unwrap();
        tx.rollback().await.unwrap();
        let page = super::super::history::page(&db, &session.id, None, 10)
            .await
            .unwrap();
        assert_eq!(page.messages.len(), 1);
        assert_eq!(page.session.budget.tool_calls, 0);
        assert_eq!(page.run.unwrap().budget.tool_calls, 0);
    }

    #[tokio::test]
    async fn restart_interrupts_inflight_messages_but_never_restarts_the_model() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        let parts = messages::MessageParts::new(vec![
            messages::MessagePart::Text {
                text: "partial".into(),
            },
            messages::MessagePart::Tool {
                id: "call".into(),
                name: "scan".into(),
                input: json!({}),
                state: messages::ToolState::Running,
                output: None,
                result: None,
            },
        ])
        .unwrap();
        let tx = db.begin().await.unwrap();
        message(
            &tx,
            &lease,
            "assistant",
            None,
            parts,
            MessageState::Streaming,
        )
        .await
        .unwrap();
        charge(&tx, &lease, Charge::Request { input_bytes: 10 })
            .await
            .unwrap();
        commit(tx, &lease).await.unwrap();
        interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap();
        let page = super::super::history::page(&db, &session.id, None, 10)
            .await
            .unwrap();
        assert_eq!(page.run.unwrap().status, RunStatus::Interrupted);
        assert_eq!(page.session.budget.requests, 1);
        assert_eq!(page.messages[1].status, "interrupted");
        assert!(matches!(
            &page.messages[1].parts.parts()[1],
            messages::MessagePart::Tool {
                state: messages::ToolState::Interrupted,
                output: None,
                ..
            }
        ));
        assert!(
            claim(&db, lease.run_id(), &uuid::Uuid::new_v4().to_string())
                .await
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            finish(&db, &lease, RunStatus::Succeeded, None).await,
            Err(AiError::Conflict)
        ));
    }

    #[tokio::test]
    async fn old_process_recovery_keeps_queued_intent_and_current_owner_untouched() {
        let (_root, db, session) = fixture().await;
        let queued = super::super::service::start(&db, request(&session), None)
            .await
            .unwrap();
        interrupt_previous(&db, &uuid::Uuid::new_v4().to_string())
            .await
            .unwrap();
        let owner = uuid::Uuid::new_v4().to_string();
        let lease = claim(&db, &queued.id, &owner).await.unwrap().unwrap();
        interrupt_previous(&db, &owner).await.unwrap();
        assert!(account(&db, &lease, Charge::ToolAttempt).await.is_ok());
    }

    #[tokio::test]
    async fn observational_counters_cross_old_turn_and_session_quotas() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        for _ in 0..70 {
            account(
                &db,
                &lease,
                Charge::Request {
                    input_bytes: 150_000,
                },
            )
            .await
            .unwrap();
            account(
                &db,
                &lease,
                Charge::Wire {
                    input_bytes: 160_000,
                },
            )
            .await
            .unwrap();
            account(&db, &lease, Charge::ToolAttempt).await.unwrap();
            account(&db, &lease, Charge::ToolOutput { bytes: 9000 })
                .await
                .unwrap();
        }
        let total = finish(&db, &lease, RunStatus::Succeeded, None)
            .await
            .unwrap()
            .budget;
        assert_eq!(total.requests, 70);
        assert_eq!(total.input_bytes, 11_200_000);
        assert_eq!(total.tool_calls, 70);
        assert_eq!(total.tool_bytes, 630_000);
    }

    #[tokio::test]
    async fn persistence_failure_does_not_publish_a_new_cursor_or_message() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        let before = super::super::history::page(&db, &session.id, None, 10)
            .await
            .unwrap()
            .session
            .sequence;
        sql(&db, "CREATE TRIGGER reject_assistant BEFORE INSERT ON ai_messages BEGIN SELECT RAISE(ABORT, 'injected failure'); END").await;
        let tx = db.begin().await.unwrap();
        assert!(matches!(
            message(
                &tx,
                &lease,
                "assistant",
                None,
                text("not committed"),
                MessageState::Complete
            )
            .await,
            Err(AiError::StorageFailed)
        ));
        tx.rollback().await.unwrap();
        let page = super::super::history::page(&db, &session.id, None, 10)
            .await
            .unwrap();
        assert_eq!(page.session.sequence, before);
        assert_eq!(page.messages.len(), 1);
    }

    #[tokio::test]
    async fn unknown_ledger_version_is_rejected_without_changing_saved_data() {
        let (_root, db, session) = fixture().await;
        let lease = running(&db, &session).await;
        let row = ai_run::Entity::find_by_id(lease.run_id())
            .one(&db)
            .await
            .unwrap()
            .unwrap();
        let mut ledger = row.budget;
        ledger["version"] = json!(999);
        ai_run::Entity::update_many()
            .col_expr(ai_run::Column::Budget, Expr::value(ledger.clone()))
            .filter(ai_run::Column::Id.eq(lease.run_id()))
            .exec(&db)
            .await
            .unwrap();
        assert!(matches!(
            account(&db, &lease, Charge::Request { input_bytes: 10 }).await,
            Err(AiError::StorageFailed)
        ));
        assert_eq!(
            ai_run::Entity::find_by_id(lease.run_id())
                .one(&db)
                .await
                .unwrap()
                .unwrap()
                .budget,
            ledger
        );
    }
}
