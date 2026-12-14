//! Controlled per-chapter narration style overrides (v2 storage in `chapter_emotions`).
mod storage;
#[cfg(test)]
mod tests;

use super::{query, types::*};
use crate::chapter_audio::NarrationCue;
use sea_orm::{ConnectionTrait, DatabaseConnection};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NarrationStyleOverride {
    pub range: ByteRange,
    pub cue: NarrationCue,
}

pub(crate) async fn load_overrides(
    db: &impl ConnectionTrait,
    source: &SourceBinding,
) -> Result<Vec<NarrationStyleOverride>, AnalysisError> {
    storage::load(db, source).await
}

pub(crate) async fn read_chapter_overrides(
    db: &impl ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
) -> Result<Vec<NarrationStyleOverride>, AnalysisError> {
    let source = query::binding(db, project_id, chapter_id).await?;
    storage::load(db, &source).await
}

fn validate_range(
    source: &SourceBinding,
    text: &str,
    range: &ByteRange,
) -> Result<(), AnalysisError> {
    if range.start < source.start || range.end > source.end || range.start >= range.end {
        return Err(AnalysisError::InvalidData);
    }
    let slice = text
        .get(range.start as usize..range.end as usize)
        .ok_or(AnalysisError::InvalidData)?;
    if slice.trim().is_empty() {
        return Err(AnalysisError::InvalidData);
    }
    Ok(())
}

/// Persist controlled narration style overrides for exact UTF-8 ranges inside a chapter.
/// `None` clears the override for that range (returning it to automatic).
pub(crate) async fn set_overrides(
    db: &DatabaseConnection,
    root: &Path,
    project_id: &str,
    chapter_id: &str,
    edits: &[(ByteRange, Option<NarrationCue>)],
) -> Result<(SourceBinding, Vec<NarrationStyleOverride>), AnalysisError> {
    let source = query::binding(db, project_id, chapter_id).await?;
    if edits.is_empty() {
        let existing = storage::load(db, &source).await?;
        return Ok((source, existing));
    }
    let text = query::read_text(root, &source)?;
    for (range, _) in edits {
        validate_range(&source, &text, range)?;
    }
    storage::replace_all(
        db,
        project_id,
        chapter_id,
        &source,
        |existing| {
            let mut map: BTreeMap<ByteRange, NarrationCue> = existing
                .into_iter()
                .map(|entry| (entry.range, entry.cue))
                .collect();
            for (range, cue) in edits {
                match cue {
                    Some(cue) => {
                        map.insert(range.clone(), *cue);
                    }
                    None => {
                        map.remove(range);
                    }
                }
            }
            map.into_iter()
                .map(|(range, cue)| NarrationStyleOverride { range, cue })
                .collect()
        },
        async |tx| query::binding(tx, project_id, chapter_id).await,
    )
    .await
}
