//! Project-scoped reads return metadata or bounded annotations, never full novel bodies.
use super::{types::*, validation};
use crate::database::entity::{
    analysis_candidate, analysis_state, analysis_version, chapter, character, source,
};
use sea_orm::{
    ColumnTrait, ConnectionTrait, EntityTrait, FromQueryResult, QueryFilter, QueryOrder,
};
use serde::{Deserialize, Serialize};
use std::path::Path;

impl From<sea_orm::DbErr> for AnalysisError {
    fn from(_: sea_orm::DbErr) -> Self {
        Self::ReadFailed
    }
}

pub(crate) async fn binding(
    db: &impl ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
) -> Result<SourceBinding, AnalysisError> {
    let c = chapter::Entity::find_by_id(chapter_id)
        .one(db)
        .await?
        .filter(|c| c.project_id == project_id)
        .ok_or(AnalysisError::NotFound)?;
    let s = source::Entity::find_by_id(&c.source_id)
        .one(db)
        .await?
        .filter(|s| s.project_id == project_id)
        .ok_or(AnalysisError::InvalidData)?;
    Ok(SourceBinding {
        project_id: project_id.into(),
        chapter_id: chapter_id.into(),
        source_id: c.source_id,
        sha256: s.text_sha256,
        start: c.start.try_into().map_err(|_| AnalysisError::InvalidData)?,
        end: c.end.try_into().map_err(|_| AnalysisError::InvalidData)?,
    })
}

pub(crate) fn read_text(root: &Path, binding: &SourceBinding) -> Result<String, AnalysisError> {
    crate::project::source_asset_text(root, &binding.sha256)
        .map_err(|_| AnalysisError::SourceChanged)
}

/// Agent runs enter on the async runtime. Both input and publication must read
/// the immutable asset off-thread, using only the digest from the frozen binding.
pub(super) async fn load_text(
    root: &Path,
    binding: &SourceBinding,
) -> Result<String, AnalysisError> {
    let root = root.to_owned();
    let digest = binding.sha256.clone();
    tauri::async_runtime::spawn_blocking(move || crate::project::source_asset_text(&root, &digest))
        .await
        .map_err(|_| AnalysisError::ReadFailed)?
        .map_err(|_| AnalysisError::SourceChanged)
}

/// Read and verify immutable source bytes before acquiring a SQLite writer slot.
/// Callers must compare this binding with the authoritative binding under the lock.
pub(crate) async fn prepare_text(
    db: &sea_orm::DatabaseConnection,
    root: &Path,
    project_id: &str,
    chapter_id: &str,
) -> Result<(SourceBinding, String), AnalysisError> {
    let source = binding(db, project_id, chapter_id).await?;
    let text = read_text(root, &source)?;
    Ok((source, text))
}

pub(crate) async fn characters(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Vec<Character>, AnalysisError> {
    character::Entity::find()
        .filter(character::Column::ProjectId.eq(project_id))
        .order_by_asc(character::Column::Id)
        .all(db)
        .await?
        .into_iter()
        .map(|row| {
            let c: Character =
                serde_json::from_value(row.content).map_err(|_| AnalysisError::InvalidData)?;
            if c.project_id != project_id
                || c.id != row.id
                || c.revision != row.revision as u32
                || c.display_name != row.display_name
                || serde_json::to_value(c.status)
                    .ok()
                    .and_then(|v| v.as_str().map(str::to_owned))
                    .as_deref()
                    != Some(row.status.as_str())
            {
                return Err(AnalysisError::InvalidData);
            }
            Ok(c)
        })
        .collect()
}

pub(crate) async fn version(
    db: &impl ConnectionTrait,
    project_id: &str,
    id: &str,
) -> Result<AnalysisVersion, AnalysisError> {
    let row = analysis_version::Entity::find_by_id(id)
        .one(db)
        .await?
        .filter(|v| v.project_id == project_id)
        .ok_or(AnalysisError::NotFound)?;
    let v: AnalysisVersion =
        serde_json::from_value(row.content).map_err(|_| AnalysisError::InvalidData)?;
    if !matches!(v.format_version, 1..=4)
        || v.id != row.id
        || v.dependencies.source.project_id != project_id
        || v.dependencies.source.chapter_id != row.chapter_id
    {
        return Err(AnalysisError::InvalidData);
    }
    Ok(v)
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct AnalysisSnapshot {
    pub binding: SourceBinding,
    pub revision: u32,
    pub human_revision: u32,
    pub version_id: Option<String>,
    pub stale: bool,
    pub segment_count: u32,
    /// 待检查片段数：归属未定（未知/歧义）且未经人工处理；已明确归属不因未确认而计入。
    pub pending_count: u32,
    pub unassigned_count: u32,
    /// 本章实际出声的不同人物，不包含旁白或群体。
    pub speaker_count: u32,
    /// 个人收听将由旁白代读的非空片段，与待检查数独立。
    pub fallback_count: u32,
    pub candidate_ids: Vec<String>,
    pub can_undo: bool,
}

pub(crate) async fn snapshot(
    db: &impl ConnectionTrait,
    root: &Path,
    project_id: &str,
    chapter_id: &str,
) -> Result<AnalysisSnapshot, AnalysisError> {
    let binding = binding(db, project_id, chapter_id).await?;
    let text = read_text(root, &binding)?;
    let state = analysis_state::Entity::find_by_id(chapter_id)
        .one(db)
        .await?
        .filter(|s| s.project_id == project_id);
    let mut snapshot = AnalysisSnapshot {
        binding,
        revision: 0,
        human_revision: 0,
        version_id: None,
        stale: false,
        segment_count: 0,
        pending_count: 0,
        unassigned_count: 0,
        speaker_count: 0,
        fallback_count: 0,
        candidate_ids: vec![],
        can_undo: false,
    };
    if let Some(state) = state {
        let v = version(db, project_id, &state.current_version_id).await?;
        snapshot.stale = v.dependencies.source != snapshot.binding;
        // Historical versions must still be structurally valid over their bound source.
        if !snapshot.stale {
            validation::validate(&v, &text, &characters(db, project_id).await?)?;
        }
        snapshot.revision = state
            .revision
            .try_into()
            .map_err(|_| AnalysisError::InvalidData)?;
        snapshot.human_revision = state
            .human_revision
            .try_into()
            .map_err(|_| AnalysisError::InvalidData)?;
        snapshot.segment_count = v.segments.len() as u32;
        snapshot.pending_count = v
            .segments
            .iter()
            .filter(|s| s.review == ReviewStatus::Unreviewed && s.attribution.is_pending())
            .count() as u32;
        snapshot.unassigned_count = v
            .segments
            .iter()
            .filter(|s| s.kind == SegmentKind::Unassigned && s.has_spoken_text(&text))
            .count() as u32;
        if !snapshot.stale {
            snapshot.speaker_count = v
                .segments
                .iter()
                .filter_map(|s| match &s.attribution {
                    Attribution::Resolved { character_id } if s.has_spoken_text(&text) => {
                        Some(character_id)
                    }
                    _ => None,
                })
                .collect::<std::collections::HashSet<_>>()
                .len() as u32;
            snapshot.fallback_count = v
                .segments
                .iter()
                .filter(|s| s.uses_narrator_fallback(&text))
                .count() as u32;
        }
        if !v.segments.iter().all(|s| s.kind == SegmentKind::Unassigned) {
            snapshot.version_id = Some(v.id);
        }
        snapshot.can_undo = state.last_edit_id.is_some() && !snapshot.stale;
    }
    snapshot.candidate_ids = analysis_candidate::Entity::find()
        .filter(analysis_candidate::Column::ProjectId.eq(project_id))
        .filter(analysis_candidate::Column::ChapterId.eq(chapter_id))
        .filter(analysis_candidate::Column::Status.eq("pending"))
        .order_by_asc(analysis_candidate::Column::Id)
        .all(db)
        .await?
        .into_iter()
        .map(|c| c.id)
        .collect();
    Ok(snapshot)
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SegmentPage {
    pub segments: Vec<Segment>,
    pub next_start: Option<u32>,
}

pub(crate) async fn segments(
    db: &impl ConnectionTrait,
    root: &Path,
    project_id: &str,
    version_id: &str,
    range: ByteRange,
    after: Option<u32>,
) -> Result<SegmentPage, AnalysisError> {
    let v = version(db, project_id, version_id).await?;
    let text = read_text(root, &v.dependencies.source)?;
    if !validation::range_valid(&text, &v.dependencies.source, &range) {
        return Err(AnalysisError::InvalidData);
    }
    let mut segments: Vec<_> = v
        .segments
        .into_iter()
        .filter(|s| {
            s.range.start < range.end
                && s.range.end > range.start
                && after.is_none_or(|start| s.range.start > start)
        })
        .take(501)
        .collect();
    let more = segments.len() > 500;
    if more {
        segments.pop();
    }
    let next_start = if more {
        segments.last().map(|s| s.range.start)
    } else {
        None
    };
    Ok(SegmentPage {
        segments,
        next_start,
    })
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DirectorySummary {
    pub chapter_id: String,
    pub version_id: String,
    pub revision: u32,
    pub segment_count: u32,
    /// 待检查片段数：归属未定且未经人工处理。
    pub pending_count: u32,
    pub stale: bool,
}
#[derive(FromQueryResult)]
struct DirectoryRow {
    chapter_id: String,
    version_id: String,
    revision: i32,
    segment_count: i64,
    pending_count: i64,
    stale: i32,
}
#[derive(FromQueryResult)]
struct IssueRow {
    chapter_id: String,
    chapter_ordinal: i32,
    source_id: String,
    chapter_start: i32,
    chapter_end: i32,
    text_sha256: String,
    version_id: String,
    segment: String,
}

/// Aggregate in SQLite: directory navigation never loads all annotation documents into React.
pub(crate) async fn directory(
    db: &impl ConnectionTrait,
    project_id: &str,
) -> Result<Vec<DirectorySummary>, AnalysisError> {
    let rows=DirectoryRow::find_by_statement(sea_orm::Statement::from_sql_and_values(sea_orm::DbBackend::Sqlite,
        "SELECT s.id AS chapter_id, s.current_version_id AS version_id, s.revision, json_array_length(v.content, '$.segments') AS segment_count, (SELECT COUNT(*) FROM json_each(v.content, '$.segments') j WHERE json_extract(j.value, '$.review')='unreviewed' AND json_extract(j.value, '$.attribution.state') IN ('unknown','ambiguous')) AS pending_count, CASE WHEN c.id IS NULL OR c.start != json_extract(v.content, '$.dependencies.source.start') OR c.end != json_extract(v.content, '$.dependencies.source.end') OR c.source_id != json_extract(v.content, '$.dependencies.source.sourceId') OR src.text_sha256 != json_extract(v.content, '$.dependencies.source.sha256') THEN 1 ELSE 0 END AS stale FROM analysis_states s JOIN analysis_versions v ON v.id=s.current_version_id LEFT JOIN chapters c ON c.id=s.id AND c.project_id=s.project_id LEFT JOIN sources src ON src.id=c.source_id WHERE s.project_id=? ORDER BY c.ordinal", [project_id.into()])).all(db).await?;
    rows.into_iter()
        .map(|r| {
            Ok(DirectorySummary {
                chapter_id: r.chapter_id,
                version_id: r.version_id,
                revision: r
                    .revision
                    .try_into()
                    .map_err(|_| AnalysisError::InvalidData)?,
                segment_count: r
                    .segment_count
                    .try_into()
                    .map_err(|_| AnalysisError::InvalidData)?,
                pending_count: r
                    .pending_count
                    .try_into()
                    .map_err(|_| AnalysisError::InvalidData)?,
                stale: r.stale != 0,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Excerpt {
    pub range: ByteRange,
    pub text: String,
    pub line: u32,
    pub truncated: bool,
}
pub(crate) async fn excerpt(
    db: &impl ConnectionTrait,
    root: &Path,
    project_id: &str,
    chapter_id: &str,
    range: ByteRange,
) -> Result<Excerpt, AnalysisError> {
    let binding = binding(db, project_id, chapter_id).await?;
    let text = read_text(root, &binding)?;
    if !validation::range_valid(&text, &binding, &range) {
        return Err(AnalysisError::InvalidData);
    }
    let mut end = range.end.min(range.start.saturating_add(8192)) as usize;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    Ok(Excerpt {
        range: ByteRange {
            start: range.start,
            end: end as u32,
        },
        text: text[range.start as usize..end].into(),
        line: super::source::LineIndex::new(&text).at(range.start),
        truncated: end < range.end as usize,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct IssueCursor {
    pub chapter_ordinal: u32,
    pub start: u32,
}
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Issue {
    pub chapter_id: String,
    pub version_id: String,
    pub segment: Segment,
}
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IssuePage {
    pub issues: Vec<Issue>,
    pub next: Option<IssueCursor>,
}
/// Cursor paging over matching current annotations only; this never starts analysis.
/// 待检查口径为异常驱动：仅归属未定（未知/歧义）且未经人工确认的片段；
/// 已明确归属的片段不因未逐段确认而进入待检查。Numeric search terms are
/// one-based source lines; remaining text retains substring matching.
pub(crate) async fn issues(
    db: &impl ConnectionTrait,
    root: &Path,
    project_id: &str,
    chapter_id: Option<&str>,
    after: Option<IssueCursor>,
    query: &str,
) -> Result<IssuePage, AnalysisError> {
    if query.chars().count() > 200 {
        return Err(AnalysisError::InvalidData);
    }
    let mut lines = Vec::new();
    let mut words = Vec::new();
    for term in query.split_whitespace() {
        if term.bytes().all(|b| b.is_ascii_digit()) {
            lines.push(
                term.parse::<u32>()
                    .map_err(|_| AnalysisError::InvalidData)?,
            );
        } else {
            words.push(term);
        }
    }
    let text_query = words.join(" ");
    let (mut ordinal, mut start) = after.as_ref().map_or((-1_i64, -1_i64), |c| {
        (i64::from(c.chapter_ordinal), i64::from(c.start))
    });
    // Reuse the most recent immutable source across rows and scan batches without
    // retaining the whole book. Never turn a missing/corrupt source into no matches.
    let mut source_hash = String::new();
    let mut source_text = String::new();
    let mut source_lines = Vec::new();
    let mut result = Vec::new();
    let mut last = None;
    loop {
        let rows=IssueRow::find_by_statement(sea_orm::Statement::from_sql_and_values(sea_orm::DbBackend::Sqlite,
            "SELECT c.id AS chapter_id, c.ordinal AS chapter_ordinal, c.source_id, c.start AS chapter_start, c.end AS chapter_end, src.text_sha256, v.id AS version_id, j.value AS segment FROM analysis_states s JOIN chapters c ON c.id=s.id AND c.project_id=s.project_id JOIN sources src ON src.id=c.source_id JOIN analysis_versions v ON v.id=s.current_version_id JOIN json_each(v.content, '$.segments') j WHERE s.project_id=? AND (? IS NULL OR c.id=?) AND c.start=json_extract(v.content, '$.dependencies.source.start') AND c.end=json_extract(v.content, '$.dependencies.source.end') AND c.source_id=json_extract(v.content, '$.dependencies.source.sourceId') AND src.text_sha256=json_extract(v.content, '$.dependencies.source.sha256') AND json_extract(j.value,'$.review')='unreviewed' AND json_extract(j.value,'$.attribution.state') IN ('unknown','ambiguous') AND (?='' OR instr(lower(c.title || ' ' || COALESCE(json_extract(j.value,'$.reason'),'') || ' ' || json_extract(j.value,'$.attribution.state') || ' ' || json_extract(j.value,'$.kind')),lower(?))>0) AND (c.ordinal>? OR (c.ordinal=? AND json_extract(j.value,'$.range.start')>?)) ORDER BY c.ordinal,json_extract(j.value,'$.range.start') LIMIT 101",
            vec![project_id.into(),chapter_id.map(str::to_owned).into(),chapter_id.map(str::to_owned).into(),text_query.clone().into(),text_query.clone().into(),ordinal.into(),ordinal.into(),start.into()])).all(db).await?;
        let exhausted = rows.len() < 101;
        for row in rows {
            let segment: Segment =
                serde_json::from_str(&row.segment).map_err(|_| AnalysisError::InvalidData)?;
            ordinal = i64::from(row.chapter_ordinal);
            start = i64::from(segment.range.start);
            if !lines.is_empty() {
                let binding = SourceBinding {
                    project_id: project_id.into(),
                    chapter_id: row.chapter_id.clone(),
                    source_id: row.source_id,
                    sha256: row.text_sha256,
                    start: row
                        .chapter_start
                        .try_into()
                        .map_err(|_| AnalysisError::InvalidData)?,
                    end: row
                        .chapter_end
                        .try_into()
                        .map_err(|_| AnalysisError::InvalidData)?,
                };
                if source_hash != binding.sha256 {
                    // Release the previous source before allocating the next one.
                    drop(std::mem::take(&mut source_text));
                    drop(std::mem::take(&mut source_lines));
                    source_text = read_text(root, &binding)?;
                    source_lines = crate::project::line_ranges(&source_text);
                    source_hash.clone_from(&binding.sha256);
                }
                if !validation::range_valid(&source_text, &binding, &segment.range) {
                    return Err(AnalysisError::InvalidData);
                }
                // Match every line touched by the half-open range, including a
                // continuation line of a multi-line segment, never the next line.
                let first =
                    source_lines.partition_point(|(_, end)| *end <= segment.range.start) + 1;
                let last = source_lines.partition_point(|(_, end)| *end < segment.range.end) + 1;
                if !lines
                    .iter()
                    .all(|line| first <= *line as usize && *line as usize <= last)
                {
                    continue;
                }
            }
            if result.len() == 100 {
                return Ok(IssuePage {
                    issues: result,
                    next: last,
                });
            }
            last = Some(IssueCursor {
                chapter_ordinal: ordinal.try_into().map_err(|_| AnalysisError::InvalidData)?,
                start: segment.range.start,
            });
            result.push(Issue {
                chapter_id: row.chapter_id,
                version_id: row.version_id,
                segment,
            });
        }
        if exhausted {
            return Ok(IssuePage {
                issues: result,
                next: None,
            });
        }
    }
}

/// Bounded annotation context for the project assistant; no source text is duplicated.
pub(crate) async fn inspect(
    db: &impl sea_orm::ConnectionTrait,
    project_id: &str,
    chapter_id: &str,
    page: u32,
) -> Result<serde_json::Value, AnalysisError> {
    if page > 100_000 {
        return Err(AnalysisError::CapacityExceeded);
    }
    let source = binding(db, project_id, chapter_id).await?;
    let all_overrides = super::emotion::load_overrides(db, &source).await?;
    let Some(state) = super::store::state(db, project_id, chapter_id).await? else {
        let style_overrides: Vec<_> = all_overrides
            .into_iter()
            .skip(page as usize * 20)
            .take(20)
            .collect();
        return Ok(serde_json::json!({
            "chapter_id": chapter_id,
            "status": "not_analyzed",
            "style_overrides": style_overrides,
        }));
    };
    let version = version(db, project_id, &state.current_version_id).await?;
    let segments: Vec<_> = version
        .segments
        .iter()
        .skip(page as usize * 5)
        .take(5)
        .collect();
    let style_overrides: Vec<_> = all_overrides
        .into_iter()
        .filter(|entry| {
            segments.iter().any(|segment| {
                entry.range.start < segment.range.end && segment.range.start < entry.range.end
            })
        })
        .take(20)
        .collect();
    let value = serde_json::json!({"chapter_id":chapter_id,"stale":version.dependencies.source != source,
        "revision":state.revision,"segments":segments,
        "style_overrides": style_overrides,
        "next_page":((page as usize + 1) * 5 < version.segments.len()).then_some(page + 1),
        "characters":characters(db, project_id).await?.iter().map(|c| serde_json::json!({"id":c.id,"name":c.display_name,"status":c.status})).take(30).collect::<Vec<_>>()});
    if serde_json::to_vec(&value)
        .map_err(|_| AnalysisError::InvalidData)?
        .len()
        > 16 * 1024
    {
        return Err(AnalysisError::CapacityExceeded);
    }
    Ok(value)
}

#[cfg(test)]
#[path = "query_test.rs"]
mod tests;

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupEditRow {
    pub id: String,
    pub line: u32,
    pub range: ByteRange,
    pub text: String,
    pub protected: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupEditPage {
    pub page: u32,
    pub total_pages: u32,
    pub rows: Vec<GroupEditRow>,
    pub groups: Vec<GroupEditOption>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GroupEditOption {
    pub id: String,
    pub name: String,
    pub line: u32,
}

pub(super) async fn group_edit_page(
    db: &impl ConnectionTrait,
    root: &Path,
    project_id: &str,
    version_id: &str,
    selected_id: &str,
    page: Option<u32>,
) -> Result<GroupEditPage, AnalysisError> {
    const PAGE_SIZE: usize = 24;
    let version = version(db, project_id, version_id).await?;
    let source = &version.dependencies.source;
    let text = read_text(root, source)?;
    let lines = super::source::LineIndex::new(&text);
    let mut groups = std::collections::BTreeMap::new();
    let speech: Vec<_> = version
        .segments
        .into_iter()
        .filter(|segment| segment.kind == SegmentKind::Speech)
        .collect();
    let selected = speech
        .iter()
        .position(|segment| segment.id == selected_id)
        .ok_or(AnalysisError::NotFound)?;
    for segment in &speech {
        if let Attribution::Group { group, .. } = &segment.attribution {
            groups
                .entry(group.id.clone())
                .or_insert_with(|| group.clone());
        }
    }
    let total_pages = speech.len().div_ceil(PAGE_SIZE) as u32;
    let page = page.unwrap_or((selected / PAGE_SIZE) as u32);
    if page >= total_pages {
        return Err(AnalysisError::InvalidData);
    }
    let rows = speech
        .into_iter()
        .skip(page as usize * PAGE_SIZE)
        .take(PAGE_SIZE)
        .map(|segment| {
            let excerpt = text
                .get(segment.range.start as usize..segment.range.end as usize)
                .ok_or(AnalysisError::InvalidData)?;
            Ok(GroupEditRow {
                id: segment.id,
                line: lines.at(segment.range.start),
                text: excerpt.trim().chars().take(160).collect(),
                protected: version.protections.iter().any(|protection| {
                    protection.fields.contains(&ProtectedField::Attribution)
                        && protection.range.start < segment.range.end
                        && protection.range.end > segment.range.start
                }),
                range: segment.range,
            })
        })
        .collect::<Result<_, AnalysisError>>()?;
    let mut groups: Vec<_> = groups.into_values().collect();
    groups.sort_by_key(|group| group.anchor.start);
    Ok(GroupEditPage {
        page,
        total_pages,
        rows,
        groups: groups
            .into_iter()
            .map(|group| GroupEditOption {
                line: lines.at(group.anchor.start),
                id: group.id,
                name: group.name,
            })
            .collect(),
    })
}
