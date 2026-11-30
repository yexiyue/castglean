//! One chapter revision for a group assignment across complete speech spans.
use super::{
    AnalysisError, AnalysisVersion, ByteRange, GroupSpeaker, GroupSpeechMode, SegmentKind,
};
use crate::chapter_analysis::{Attribution, validation::range_valid};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum GroupSelection {
    Existing { id: String },
    New { name: String, anchor: ByteRange },
}

pub(super) fn assign(
    next: &mut AnalysisVersion,
    text: &str,
    ids: &[String],
    target: &GroupSelection,
    mode: GroupSpeechMode,
) -> Result<(), AnalysisError> {
    let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
    if selected.is_empty() || selected.len() != ids.len() {
        return Err(AnalysisError::InvalidData);
    }
    let mut segments = next
        .segments
        .iter()
        .filter(|s| selected.contains(s.id.as_str()));
    if segments.clone().count() != ids.len() || segments.any(|s| s.kind != SegmentKind::Speech) {
        return Err(AnalysisError::Conflict);
    }
    let group = match target {
        GroupSelection::Existing { id } => next
            .segments
            .iter()
            .find_map(|s| match &s.attribution {
                Attribution::Group { group, .. } if group.id == *id => Some(group.clone()),
                _ => None,
            })
            .ok_or(AnalysisError::Conflict)?,
        GroupSelection::New { name, anchor } => {
            if !range_valid(text, &next.dependencies.source, anchor) {
                return Err(AnalysisError::InvalidData);
            }
            GroupSpeaker {
                id: uuid::Uuid::new_v4().to_string(),
                name: name.trim().to_owned(),
                anchor: anchor.clone(),
            }
        }
    };
    let attribution = Attribution::Group { group, mode };
    for id in ids {
        super::edit_segment(next, id, SegmentKind::Speech, &attribution, true)?;
    }
    Ok(())
}

pub(super) fn verify_existing(
    current: &AnalysisVersion,
    attribution: &Attribution,
) -> Result<(), AnalysisError> {
    if let Attribution::Group { group, .. } = attribution
        && !current.segments.iter().any(|segment| {
            matches!(&segment.attribution, Attribution::Group { group: known, .. } if known == group)
        })
    {
        return Err(AnalysisError::InvalidData);
    }
    Ok(())
}
