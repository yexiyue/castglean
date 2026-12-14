//! Versioned v2 controlled narration style overrides per chapter, stored in `chapter_emotions`.
use super::{NarrationStyleOverride, SourceBinding};
use crate::chapter_analysis::AnalysisError;
use crate::database::entity::chapter_emotion as stored;
use sea_orm::{
    ConnectionTrait, DatabaseConnection, EntityTrait, Set, TransactionTrait, sea_query::OnConflict,
};
use serde::{Deserialize, Serialize};

// v1 stored manual 28-label classification entries; v2 stores controlled NarrationCue overrides.
const VERSION: u32 = 2;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Document {
    version: u32,
    source: SourceBinding,
    entries: Vec<NarrationStyleOverride>,
}

#[derive(Deserialize)]
struct VersionHeader {
    version: u32,
}

pub(super) async fn load(
    db: &impl ConnectionTrait,
    source: &SourceBinding,
) -> Result<Vec<NarrationStyleOverride>, AnalysisError> {
    let Some(row) =
        stored::Entity::find_by_id((source.project_id.clone(), source.chapter_id.clone()))
            .one(db)
            .await?
    else {
        return Ok(vec![]);
    };
    // Gracefully ignore legacy v1 manual-emotion documents or mismatched versions.
    let Ok(header) = serde_json::from_str::<VersionHeader>(&row.record) else {
        return Ok(vec![]);
    };
    if header.version != VERSION {
        return Ok(vec![]);
    }
    let Ok(doc) = serde_json::from_str::<Document>(&row.record) else {
        return Ok(vec![]);
    };
    if doc.source != *source {
        return Ok(vec![]);
    }
    Ok(doc
        .entries
        .into_iter()
        .filter(|entry| {
            entry.range.start >= source.start
                && entry.range.end <= source.end
                && entry.range.start < entry.range.end
        })
        .collect())
}

async fn save_in_tx(
    tx: &impl ConnectionTrait,
    source: &SourceBinding,
    entries: &[NarrationStyleOverride],
) -> Result<(), AnalysisError> {
    if entries.is_empty() {
        stored::Entity::delete_by_id((source.project_id.clone(), source.chapter_id.clone()))
            .exec(tx)
            .await?;
        return Ok(());
    }
    let record = serde_json::to_string(&Document {
        version: VERSION,
        source: source.clone(),
        entries: entries.to_vec(),
    })
    .map_err(|_| AnalysisError::InvalidData)?;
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
    .exec(tx)
    .await?;
    Ok(())
}

pub(super) async fn replace_all(
    db: &DatabaseConnection,
    project_id: &str,
    chapter_id: &str,
    expected_source: &SourceBinding,
    update: impl FnOnce(Vec<NarrationStyleOverride>) -> Vec<NarrationStyleOverride>,
    resolve_source: impl AsyncFnOnce(
        &sea_orm::DatabaseTransaction,
    ) -> Result<SourceBinding, AnalysisError>,
) -> Result<(SourceBinding, Vec<NarrationStyleOverride>), AnalysisError> {
    let tx = db.begin().await?;
    crate::project::store::lock(&tx, project_id)
        .await
        .map_err(|_| AnalysisError::Conflict)?;
    let source = resolve_source(&tx).await?;
    if source.project_id != project_id || source.chapter_id != chapter_id {
        return Err(AnalysisError::NotFound);
    }
    if source != *expected_source {
        return Err(AnalysisError::Conflict);
    }
    let existing = load(&tx, &source).await?;
    let next = update(existing);
    save_in_tx(&tx, &source, &next).await?;
    tx.commit().await?;
    Ok((source, next))
}
