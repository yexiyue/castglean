//! One versioned document per chapter, committed only after all targets succeed.
use super::{EmotionError, EmotionTarget, Entry, SourceBinding, check_cancelled};
use crate::database::entity::chapter_emotion as stored;
use castglean_emotion::REVISION;
use sea_orm::{
    ConnectionTrait, DatabaseConnection, EntityTrait, Set, TransactionTrait, sea_query::OnConflict,
};
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

// Increment for changes to segmentation, context, label thresholds or the record format.
const VERSION: u32 = 1;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document<Entries = Vec<Entry>> {
    version: u32,
    model_revision: String,
    source: SourceBinding,
    entries: Entries,
}

pub(super) async fn load(
    db: &impl ConnectionTrait,
    source: &SourceBinding,
) -> Result<Vec<Entry>, EmotionError> {
    let Some(row) =
        stored::Entity::find_by_id((source.project_id.clone(), source.chapter_id.clone()))
            .one(db)
            .await?
    else {
        return Ok(vec![]);
    };
    let doc: Document = serde_json::from_str(&row.record).map_err(|_| EmotionError::Failed)?;
    if doc.version != VERSION || doc.model_revision != REVISION || doc.source != *source {
        return Ok(vec![]);
    }
    Ok(doc.entries)
}

pub(super) async fn save(
    db: &DatabaseConnection,
    target: &EmotionTarget,
    version: Option<String>,
    entries: Vec<&Entry>,
    token: &CancellationToken,
) -> Result<(), EmotionError> {
    check_cancelled(token)?;
    let source = &target.source;
    let record = serde_json::to_string(&Document {
        version: VERSION,
        model_revision: REVISION.into(),
        source: source.clone(),
        entries,
    })
    .map_err(|_| EmotionError::Failed)?;
    let tx = db.begin().await?;
    crate::project::store::lock(&tx, &source.project_id)
        .await
        .map_err(|_| EmotionError::Changed)?;
    if target.current(&tx).await? != version {
        return Err(EmotionError::Changed);
    }
    stored::Entity::insert(stored::ActiveModel {
        project_id: Set(source.project_id.clone()),
        chapter_id: Set(source.chapter_id.clone()),
        record: Set(record),
    })
    .on_conflict(
        OnConflict::columns([stored::Column::ProjectId, stored::Column::ChapterId])
            .update_columns([stored::Column::Record])
            .to_owned(),
    )
    .exec(&tx)
    .await?;
    check_cancelled(token)?;
    tx.commit().await?;
    Ok(())
}
