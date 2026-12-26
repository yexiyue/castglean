//! Directory projection only. Playback checks the actual WAVs again via reusable_recording.
use super::{AppStateError, ChapterAudioMode, ChapterAudioState};
use sea_orm::{ConnectionTrait, DbBackend, FromQueryResult, Statement};

#[derive(FromQueryResult)]
struct Candidate {
    chapter_id: String,
    media: String,
}

// (run_id, index) is unique. Check both endpoints and all unit states without
// loading synthesis configurations or making one database request per chapter.
const CANDIDATES: &str = r#"
SELECT r.chapter_id, json_group_array(u.media_id) FILTER (WHERE u.status = 'done') AS media
FROM chapter_audio_runs r
JOIN chapters c ON c.project_id = r.project_id AND c.id = r.chapter_id AND c.source_id = r.source_id
JOIN sources s ON s.project_id = r.project_id AND s.id = c.source_id AND s.text_sha256 = r.source_sha256
JOIN chapter_audio_units u ON u.run_id = r.id
WHERE r.project_id = ? AND r.mode = ? AND r.status = 'succeeded' AND r.adoption = 'adopted'
GROUP BY r.id
HAVING count(*) = r.unit_count
    AND min(u."index") = 0 AND max(u."index") = r.unit_count - 1
    AND max(CASE WHEN u."index" = 0 THEN u.range_start END) = c.start
    AND max(CASE WHEN u."index" = r.unit_count - 1 THEN u.range_end END) = c.end
    AND count(*) FILTER (WHERE u.status = 'done') > 0
    AND count(*) FILTER (WHERE u.status = 'empty' OR (u.status = 'done' AND u.media_id IS NOT NULL)) = r.unit_count
ORDER BY c.ordinal
"#;

pub(super) async fn chapters(
    db: &impl ConnectionTrait,
    audio: &ChapterAudioState,
    project_id: &str,
    mode: ChapterAudioMode,
) -> Result<Vec<String>, AppStateError> {
    let rows = Candidate::find_by_statement(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        CANDIDATES,
        [project_id.into(), mode.as_str().into()],
    ))
    .all(db)
    .await
    .map_err(|_| AppStateError::Unavailable)?;
    let mut chapters = Vec::with_capacity(rows.len());
    for row in rows {
        let media: Vec<String> =
            serde_json::from_str(&row.media).map_err(|_| AppStateError::Unavailable)?;
        if media.iter().all(|id| audio.media_path(id).is_some()) {
            chapters.push(row.chapter_id);
        }
    }
    Ok(chapters)
}
