//! Chapter-local casting choices. Segment overrides are anchored to exact source ranges.
use super::ChapterAudioError;
use crate::{
    chapter_analysis::{Attribution, ByteRange, Segment, SourceBinding},
    database::entity::chapter_group_voice as stored,
    voice_binding::VoiceRef,
};
use sea_orm::{
    ColumnTrait, ConnectionTrait, DatabaseConnection, DbBackend, EntityTrait, QueryFilter, Set,
    Statement, TransactionTrait, sea_query::OnConflict,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupVoiceSetting {
    pub group_id: String,
    pub range: Option<ByteRange>,
    pub voice: VoiceRef,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GroupVoiceEdit {
    pub version_id: String,
    pub group_id: String,
    pub segment_id: Option<String>,
    pub expected: Option<VoiceRef>,
    pub voice: Option<VoiceRef>,
}

pub(super) fn effective<'a>(
    settings: &'a [GroupVoiceSetting],
    group_id: &str,
    range: Option<&ByteRange>,
    narrator: Option<&'a VoiceRef>,
) -> (Option<&'a VoiceRef>, bool) {
    let mut shared = narrator;
    for setting in settings
        .iter()
        .filter(|setting| setting.group_id == group_id)
    {
        match &setting.range {
            Some(candidate) if Some(candidate) == range => return (Some(&setting.voice), true),
            None => shared = Some(&setting.voice),
            _ => {}
        }
    }
    (shared, false)
}

fn matching_segment(segment: &Segment, group_id: &str) -> bool {
    matches!(&segment.attribution, Attribution::Group { group, .. } if group.id == group_id)
}

pub(super) async fn read(
    db: &impl ConnectionTrait,
    source: &SourceBinding,
) -> Result<Vec<GroupVoiceSetting>, ChapterAudioError> {
    let rows = stored::Entity::find()
        .filter(stored::Column::ProjectId.eq(&source.project_id))
        .filter(stored::Column::ChapterId.eq(&source.chapter_id))
        .filter(stored::Column::SourceSha256.eq(&source.sha256))
        .all(db)
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    rows.into_iter()
        .map(|row| {
            Ok(GroupVoiceSetting {
                group_id: row.group_id,
                range: decode_range(row.range_start, row.range_end)?,
                voice: row.voice,
            })
        })
        .collect()
}

fn decode_range(start: i32, end: i32) -> Result<Option<ByteRange>, ChapterAudioError> {
    match (start, end) {
        (-1, -1) => Ok(None),
        (start, end) if start >= 0 && end > start => Ok(Some(ByteRange {
            start: start as u32,
            end: end as u32,
        })),
        _ => Err(ChapterAudioError::InvalidData),
    }
}

pub(super) async fn apply(
    db: &DatabaseConnection,
    project_id: &str,
    chapter_id: &str,
    edit: GroupVoiceEdit,
) -> Result<Vec<GroupVoiceSetting>, ChapterAudioError> {
    let tx = db
        .begin()
        .await
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    crate::project::store::lock(&tx, project_id)
        .await
        .map_err(|_| ChapterAudioError::NotFound)?;
    let state = crate::chapter_analysis::analysis_state(&tx, project_id, chapter_id)
        .await?
        .filter(|state| state.current_version_id == edit.version_id)
        .ok_or(ChapterAudioError::Conflict)?;
    let version =
        crate::chapter_analysis::analysis_version(&tx, project_id, &state.current_version_id)
            .await?;
    let binding = crate::chapter_analysis::analysis_binding(&tx, project_id, chapter_id).await?;
    if version.dependencies.source != binding {
        return Err(ChapterAudioError::InvalidData);
    }
    let segment = version
        .segments
        .iter()
        .find(|segment| {
            matching_segment(segment, &edit.group_id)
                && edit.segment_id.as_ref().is_none_or(|id| segment.id == *id)
        })
        .ok_or(ChapterAudioError::NotFound)?;
    let range = edit.segment_id.as_ref().map(|_| &segment.range);
    let settings = read(&tx, &binding).await?;
    let current = settings
        .iter()
        .find(|setting| setting.group_id == edit.group_id && setting.range.as_ref() == range)
        .map(|setting| &setting.voice);
    if current != edit.voice.as_ref() {
        if current != edit.expected.as_ref() {
            return Err(ChapterAudioError::Conflict);
        }
        let (start, end) = range.map_or((-1, -1), |range| (range.start as i32, range.end as i32));
        if let Some(voice) = edit.voice {
            stored::Entity::insert(stored::ActiveModel {
                project_id: Set(project_id.into()),
                chapter_id: Set(chapter_id.into()),
                group_id: Set(edit.group_id),
                range_start: Set(start),
                range_end: Set(end),
                source_sha256: Set(binding.sha256.clone()),
                voice: Set(voice),
            })
            .on_conflict(
                OnConflict::columns([
                    stored::Column::ProjectId,
                    stored::Column::ChapterId,
                    stored::Column::GroupId,
                    stored::Column::RangeStart,
                    stored::Column::RangeEnd,
                ])
                .update_columns([stored::Column::SourceSha256, stored::Column::Voice])
                .to_owned(),
            )
            .exec(&tx)
            .await
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        } else {
            stored::Entity::delete_by_id((
                project_id.to_owned(),
                chapter_id.to_owned(),
                edit.group_id,
                start,
                end,
            ))
            .exec(&tx)
            .await
            .map_err(|_| ChapterAudioError::WriteFailed)?;
        }
    }
    let settings = read(&tx, &binding).await?;
    tx.commit()
        .await
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    Ok(settings)
}

pub(crate) struct GroupVoiceReference {
    pub project_id: String,
    pub chapter_id: String,
    pub group_id: String,
    pub group_name: String,
    pub range: Option<ByteRange>,
}

pub(crate) async fn references(
    db: &impl ConnectionTrait,
    voice: &VoiceRef,
) -> Result<Vec<GroupVoiceReference>, ChapterAudioError> {
    let encoded = serde_json::to_string(voice).map_err(|_| ChapterAudioError::InvalidData)?;
    let rows = db.query_all_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT v.project_id, v.chapter_id, v.group_id, v.range_start, v.range_end, v.source_sha256, s.current_version_id
         FROM chapter_group_voices v
         JOIN chapters c ON c.id = v.chapter_id AND c.project_id = v.project_id
         JOIN analysis_states s ON s.id = v.chapter_id AND s.project_id = v.project_id
         WHERE NOT EXISTS (
             SELECT 1 FROM json_each(?) AS expected
             WHERE json_extract(v.voice, '$.' || expected.key) IS NOT expected.value
         )
         ORDER BY v.project_id, v.chapter_id, v.group_id, v.range_start",
        [encoded.into()],
    )).await.map_err(|_| ChapterAudioError::ReadFailed)?;
    let mut found = Vec::new();
    let mut current = None;
    for row in rows {
        let invalid = |_| ChapterAudioError::InvalidData;
        let project_id: String = row.try_get("", "project_id").map_err(invalid)?;
        let chapter_id: String = row.try_get("", "chapter_id").map_err(invalid)?;
        let group_id: String = row.try_get("", "group_id").map_err(invalid)?;
        let version_id: String = row.try_get("", "current_version_id").map_err(invalid)?;
        if current.as_ref().is_none_or(|(id, _, _)| *id != version_id) {
            let version =
                crate::chapter_analysis::analysis_version(db, &project_id, &version_id).await?;
            let source =
                crate::chapter_analysis::analysis_binding(db, &project_id, &chapter_id).await?;
            let segments = if version.dependencies.source == source {
                version.segments
            } else {
                Vec::new()
            };
            current = Some((version_id, source.sha256, segments));
        }
        let digest: String = row.try_get("", "source_sha256").map_err(invalid)?;
        if current
            .as_ref()
            .is_none_or(|(_, sha256, _)| *sha256 != digest)
        {
            continue;
        }
        let range = decode_range(
            row.try_get("", "range_start").map_err(invalid)?,
            row.try_get("", "range_end").map_err(invalid)?,
        )?;
        let Some(group_name) = current.as_ref().and_then(|(_, _, segments)| {
            segments
                .iter()
                .find_map(|segment| match &segment.attribution {
                    Attribution::Group { group, .. }
                        if group.id == group_id
                            && range.as_ref().is_none_or(|range| *range == segment.range) =>
                    {
                        Some(group.name.clone())
                    }
                    _ => None,
                })
        }) else {
            continue;
        };
        found.push(GroupVoiceReference {
            project_id,
            chapter_id,
            group_id,
            group_name,
            range,
        });
    }
    Ok(found)
}
