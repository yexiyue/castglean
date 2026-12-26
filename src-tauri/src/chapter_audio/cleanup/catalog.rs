//! One relational snapshot. Never accept file names or a deletion list from IPC.
use super::{Error, Scope};
use sea_orm::{ConnectionTrait, DbBackend, FromQueryResult, Statement};
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq, FromQueryResult)]
pub(super) struct Recording {
    pub id: String,
    pub chapter_id: String,
    pub title: Option<String>,
    revision: i32,
    adoption: String,
    pub final_media_id: Option<String>,
    pub units: String,
    eligible: bool,
}

#[derive(Default, PartialEq, Eq)]
pub(super) struct History {
    recent: HashSet<String>,
    finished: HashSet<String>,
    in_use: HashSet<String>,
}

impl History {
    pub(super) fn new(
        entries: impl Iterator<Item = (String, bool, Option<String>)>,
        keep: u32,
        active: Option<String>,
    ) -> Self {
        let mut history = Self::default();
        history.in_use.extend(active);
        for (chapter, finished, run) in entries {
            // A manual completion without a bookmark is not a listening session.
            if run.is_some() && history.recent.len() < keep as usize {
                history.recent.insert(chapter.clone());
            }
            if finished {
                history.finished.insert(chapter);
            } else {
                history.in_use.extend(run);
            }
        }
        history
    }

    pub(super) fn allows(&self, row: &Recording, scope: Scope) -> bool {
        row.eligible
            && !self.in_use.contains(&row.id)
            && !self.recent.contains(&row.chapter_id)
            && match scope {
                Scope::Finished => self.finished.contains(&row.chapter_id),
                Scope::Unused => row.adoption != "adopted",
            }
    }
}

// Keep derived takes, their sources, undecided or resumable work, manual
// adoptions, pause edits (including undo), and explicit narration directions.
// Check shared media identities across *all* projects, not just the open book.
const INVENTORY: &str = r#"
WITH shared AS (
    SELECT media FROM (
        SELECT media_id AS media FROM chapter_audio_units WHERE media_id IS NOT NULL
        UNION ALL
        SELECT final_media_id FROM chapter_audio_runs WHERE final_media_id IS NOT NULL
    ) GROUP BY media HAVING count(*) > 1
)
SELECT r.id, r.chapter_id, c.title, r.revision, r.adoption, r.final_media_id,
    (SELECT json_group_array(json_array(u."index", u.media_id) ORDER BY u."index")
     FROM chapter_audio_units u WHERE u.run_id=r.id AND u.media_id IS NOT NULL) AS units,
    coalesce((
        s.id IS NOT NULL AND r.status='succeeded' AND r.stage='finished'
        AND r.mode IN ('narrator','multi_role') AND r.kind='generation' AND r.adoption IN ('none','adopted','rejected')
        AND r.parent_run_id IS NULL AND r.inherited_units=0
        AND r.id NOT IN (SELECT parent_run_id FROM chapter_audio_runs WHERE parent_run_id IS NOT NULL)
        AND r.id NOT IN (SELECT id FROM chapter_audio_arrangements)
        AND r.id NOT IN (
            SELECT json_extract(item.value,'$.chapter.runId')
            FROM listening_batches b, json_each(b.record, '$.items') item
            WHERE json_extract(b.record,'$.status') IN ('stopped','interrupted','running')
              AND json_extract(item.value,'$.chapter.runId') IS NOT NULL
        )
        AND r.id NOT IN (SELECT json_extract(result,'$.runId') FROM command_receipts
                         WHERE operation IN ('chapter_audio_adopt','chapter_audio_edit') AND project_id=?1
                           AND json_extract(result,'$.runId') IS NOT NULL)
        AND r.final_media_id IS NOT NULL AND r.final_media_id NOT IN (SELECT media FROM shared)
        AND r.unit_count > 0 AND r.unit_count=(SELECT count(*) FROM chapter_audio_units WHERE run_id=r.id)
        AND NOT EXISTS (
            SELECT 1 FROM chapter_audio_units u WHERE u.run_id=r.id AND (
                u."index" < 0 OR u."index" >= r.unit_count
                OR (u."index"=0 AND u.range_start!=c.start)
                OR (u."index"=r.unit_count-1 AND u.range_end!=c.end)
                OR u.status NOT IN ('done','empty')
                OR (u.status='done') != (u.media_id IS NOT NULL)
                OR u.media_id IN (SELECT media FROM shared)
                OR CASE WHEN json_valid(u.config) THEN json_extract(u.config,'$.style.state')='explicit'
                        ELSE u.status='done' END
            )
        )
    ), 0) AS eligible
FROM chapter_audio_runs r
LEFT JOIN chapters c ON c.project_id=r.project_id AND c.id=r.chapter_id AND c.source_id=r.source_id
LEFT JOIN sources s ON s.project_id=r.project_id AND s.id=c.source_id AND s.text_sha256=r.source_sha256
WHERE r.project_id=?1 ORDER BY c.ordinal, r.id
"#;

pub(super) async fn catalog(
    db: &impl ConnectionTrait,
    project: &str,
) -> Result<Vec<Recording>, Error> {
    Recording::find_by_statement(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        INVENTORY,
        [project.into()],
    ))
    .all(db)
    .await
    .map_err(|_| Error::ReadFailed)
}

pub(super) async fn busy(db: &impl ConnectionTrait, project: &str) -> Result<bool, Error> {
    db.query_one_raw(Statement::from_sql_and_values(
        DbBackend::Sqlite,
        "SELECT 1 FROM chapter_audio_runs WHERE project_id=?1 AND status IN ('queued','running','cancelling')
         UNION ALL SELECT 1 FROM listening_batches WHERE project_id=?1 AND json_extract(record,'$.status')='running' LIMIT 1",
        [project.into()],
    )).await.map(|row| row.is_some()).map_err(|_| Error::ReadFailed)
}

pub(super) async fn forget(
    db: &impl ConnectionTrait,
    project: &str,
    ids: &[String],
) -> Result<(), Error> {
    let json = serde_json::to_string(ids).map_err(|_| Error::InvalidData)?;
    for sql in [
        "DELETE FROM chapter_audio_units WHERE run_id IN
            (SELECT id FROM chapter_audio_runs WHERE project_id=?1 AND id IN (SELECT value FROM json_each(?2)))",
        "DELETE FROM chapter_audio_runs WHERE project_id=?1 AND id IN (SELECT value FROM json_each(?2))",
    ] {
        let result = db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite, sql, [project.into(), json.as_str().into()],
        )).await.map_err(|_| Error::WriteFailed)?;
        if result.rows_affected() < ids.len() as u64 {
            return Err(Error::Conflict);
        }
    }
    Ok(())
}
