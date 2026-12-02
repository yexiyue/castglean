//! Bounded manuscript context and read-only suggestions for a frozen selection.
use super::{edits::ManualSpeaker, query, store, types::*, validation};
use sea_orm::ConnectionTrait;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

const SELECTION_BYTES: u32 = 6000;
const CONTEXT_BYTES: usize = 1200;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SelectionAttributionTarget {
    pub source: SourceBinding,
    pub revision: u32,
    pub range: ByteRange,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SelectionAttributionSuggestion {
    pub target: SelectionAttributionTarget,
    pub kind: Option<SegmentKind>,
    pub speaker: Option<ManualSpeaker>,
    pub reason: String,
}

#[derive(Deserialize, schemars::JsonSchema)]
#[serde(deny_unknown_fields)]
pub(crate) struct Reply {
    pub kind: Option<SegmentKind>,
    pub name: Option<String>,
    #[schemars(length(min = 1, max = 350))]
    pub reason: String,
}

pub(crate) async fn check_current(
    db: &impl ConnectionTrait,
    target: &SelectionAttributionTarget,
) -> Result<(), AnalysisError> {
    let source = &target.source;
    let binding = query::binding(db, &source.project_id, &source.chapter_id).await?;
    let current = store::state(db, &source.project_id, &source.chapter_id).await?;
    if binding != *source || current.map_or(0, |state| state.revision as u32) != target.revision {
        return Err(AnalysisError::Conflict);
    }
    let range = &target.range;
    if range.start < source.start
        || range.end > source.end
        || range.end <= range.start
        || range.end - range.start > SELECTION_BYTES
    {
        return Err(AnalysisError::InvalidData);
    }
    Ok(())
}

pub(crate) async fn read(
    db: &impl ConnectionTrait,
    root: PathBuf,
    target: SelectionAttributionTarget,
) -> Result<serde_json::Value, AnalysisError> {
    check_current(db, &target).await?;
    tokio::task::spawn_blocking(move || {
        let text = query::read_text(&root, &target.source)?;
        excerpt(&text, &target.source, &target.range).ok_or(AnalysisError::InvalidData)
    })
    .await
    .map_err(|_| AnalysisError::ReadFailed)?
}

fn excerpt(text: &str, source: &SourceBinding, range: &ByteRange) -> Option<serde_json::Value> {
    if !validation::range_valid(text, source, range) || range.end - range.start > SELECTION_BYTES {
        return None;
    }
    let start = range.start as usize;
    let end = range.end as usize;
    let selected = &text[start..end];
    if selected
        .trim_matches(|ch: char| ch.is_whitespace() || ch == '\u{feff}')
        .is_empty()
    {
        return None;
    }
    let before = start
        .saturating_sub(CONTEXT_BYTES)
        .max(source.start as usize);
    let after = end.saturating_add(CONTEXT_BYTES).min(source.end as usize);
    Some(serde_json::json!({
        "before": text.get(text.ceil_char_boundary(before)..start)?,
        "selection": selected,
        "after": text.get(end..text.floor_char_boundary(after))?,
    }))
}

pub(crate) async fn suggest(
    db: &impl ConnectionTrait,
    target: SelectionAttributionTarget,
    Reply { kind, name, reason }: Reply,
) -> Result<SelectionAttributionSuggestion, AnalysisError> {
    check_current(db, &target).await?;
    let reason = reason.trim();
    if reason.is_empty() || reason.chars().count() > 350 || reason.contains('\0') {
        return Err(AnalysisError::InvalidData);
    }
    let speaker = match (kind, name.as_deref().map(str::trim)) {
        (None, None) => None,
        (Some(SegmentKind::Narration), None) => Some(ManualSpeaker::Narrator),
        (Some(SegmentKind::Speech | SegmentKind::Thought), Some(name))
            if !name.is_empty()
                && name.chars().count() <= 120
                && !name.chars().any(char::is_control) =>
        {
            let characters = query::characters(db, &target.source.project_id).await?;
            let mut matching = characters
                .iter()
                .filter(|character| character.display_name == name);
            match (matching.next(), matching.next()) {
                (Some(character), None) => Some(ManualSpeaker::Existing {
                    character_id: character.id.clone(),
                }),
                (None, None) => Some(ManualSpeaker::New { name: name.into() }),
                _ => None,
            }
        }
        _ => return Err(AnalysisError::InvalidData),
    };
    Ok(SelectionAttributionSuggestion {
        target,
        kind,
        speaker,
        reason: reason.into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn excerpt_keeps_utf8_boundaries_and_never_crosses_chapters() {
        let before = "界".repeat(500);
        let after = "风".repeat(500);
        let selected = "阿岚说🙂";
        let text = format!("上章{before}{selected}{after}下章");
        let source = SourceBinding {
            project_id: "project".into(),
            chapter_id: "chapter".into(),
            source_id: "source".into(),
            sha256: "fixture".into(),
            start: "上章".len() as u32,
            end: (text.len() - "下章".len()) as u32,
        };
        let range = ByteRange {
            start: ("上章".len() + before.len()) as u32,
            end: ("上章".len() + before.len() + selected.len()) as u32,
        };
        assert_eq!(
            excerpt(&text, &source, &range),
            Some(json!({
                "before": "界".repeat(400),
                "selection": selected,
                "after": "风".repeat(400),
            }))
        );
        assert!(
            excerpt(
                &text,
                &source,
                &ByteRange {
                    start: range.start + 1,
                    end: range.end
                }
            )
            .is_none()
        );
        assert!(
            excerpt(
                &text,
                &source,
                &ByteRange {
                    start: 0,
                    end: range.end
                }
            )
            .is_none()
        );
    }
}
