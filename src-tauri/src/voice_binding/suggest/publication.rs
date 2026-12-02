//! Atomic suggestion and conversation-result publication.
use super::super::types::*;
use crate::ai::{
    RunFailure,
    messages::ResultReference,
    output::Output,
    runs::{self, Lease},
};
use crate::database::entity::casting_suggestion;
use sea_orm::{ActiveModelTrait, DatabaseConnection, EntityTrait, Set, TransactionTrait};

pub(super) async fn publish(
    db: &DatabaseConnection,
    lease: &Lease,
    suggestion: &StoredCastingSuggestion,
) -> Result<(), RunFailure> {
    let run_id = lease.run_id().to_owned();
    let tx = db.begin().await.map_err(|_| RunFailure::StorageFailed)?;
    let run = runs::lock(&tx, lease, false)
        .await
        .map_err(|_| RunFailure::Cancelled)?;
    let project_id = crate::database::entity::ai_session::Entity::find_by_id(run.session_id)
        .one(&tx)
        .await
        .map_err(|_| RunFailure::StorageFailed)?
        .ok_or(RunFailure::StorageFailed)?
        .project_id;
    super::auditions::mark_published(&tx, lease, &suggestion.previews).await?;
    casting_suggestion::ActiveModel {
        run_id: Set(run_id.clone()),
        project_id: Set(project_id),
        content: Set(serde_json::to_value(suggestion).map_err(|_| RunFailure::StorageFailed)?),
        created_at: Set(crate::timestamp::unix_seconds()),
    }
    .insert(&tx)
    .await
    .map_err(|_| RunFailure::StorageFailed)?;
    Output::commit_result(
        tx,
        lease,
        ResultReference {
            kind: "casting_suggestion".into(),
            id: run_id,
            summary: "选角建议已生成，等待人工逐项采用。".into(),
            notice: None,
        },
    )
    .await
    .map(|_| ())
    .map_err(|_| RunFailure::StorageFailed)
}
