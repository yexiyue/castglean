//! Resolve a player's unit-local media interval from the recording it actually used.
use super::{media, store};
use crate::database::entity::{chapter_audio_run as run, chapter_audio_unit as unit};
use sea_orm::{
    ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter, QueryOrder, TransactionTrait,
};

/// Local evidence only. Neither the asset identity nor the fingerprint leaves the host.
pub(crate) struct Spoken {
    pub project: String,
    pub chapter: String,
    pub duration_ms: f64,
    pub narrator: bool,
    pub reference: Option<(String, String)>,
}

pub(super) fn narrator(unit: &unit::Model) -> Option<bool> {
    match (unit.target_kind.as_str(), unit.character_id.is_empty()) {
        ("narrator", true) => Some(true),
        ("character", false) => Some(false),
        // A group can only use a library reference via the narrator fallback.
        ("group_chorus" | "group_anonymous", false) => Some(true),
        _ => None,
    }
}

fn allows_listening(row: &run::Model) -> bool {
    match (row.status.as_str(), row.adoption.as_str()) {
        ("succeeded", "adopted") => matches!(row.kind.as_str(), "generation" | "redo" | "retake"),
        // Buffered listening can start with the first committed unit. A retake
        // is a comparison candidate until its explicit adoption, even mid-run.
        ("queued" | "running", "none") => matches!(row.kind.as_str(), "generation" | "redo"),
        _ => false,
    }
}

pub(crate) async fn resolve(
    db: &DatabaseConnection,
    run_id: &str,
    index: u32,
    media_id: &str,
) -> Option<Spoken> {
    let index = i32::try_from(index).ok()?;
    if run_id.is_empty() || !media::valid_id(media_id) {
        return None;
    }
    // Read adoption and the media in one snapshot. Only the requested unit and
    // the chapter start (for frozen style validation) are needed per span.
    let tx = db.begin().await.ok()?;
    let row = store::find(&tx, run_id).await.ok()?;
    if !allows_listening(&row)
        || row.project_id.is_empty()
        || row.chapter_id.is_empty()
        || index >= row.unit_count
        || row.final_media_id.as_deref() == Some(media_id)
    {
        return None;
    }
    let units = unit::Entity::find()
        .filter(unit::Column::RunId.eq(run_id))
        .filter(unit::Column::Index.is_in([0, index]))
        .order_by_asc(unit::Column::Index)
        .all(&tx)
        .await
        .ok()?;
    tx.commit().await.ok()?;
    let first = units.first()?;
    let unit = units.last()?;
    // Pauses share the preceding unit index but always have a separate media ID.
    if first.index != 0
        || unit.index != index
        || unit.status != "done"
        || unit.media_id.as_deref() != Some(media_id)
        || unit.range_start < first.range_start
        || unit.range_end <= unit.range_start
    {
        return None;
    }
    let duration_ms = unit.duration_ms.filter(|ms| ms.is_finite() && *ms > 0.0)?;
    let config = store::unit_config(&row, unit, first.range_start)?;
    if row.analysis_version_id.is_none() && unit.target_kind != "narrator" {
        return None;
    }
    Some(Spoken {
        project: row.project_id,
        chapter: row.chapter_id,
        duration_ms,
        narrator: narrator(unit)?,
        reference: config.reference.map(|r| (r.id, r.fingerprint)),
    })
}
