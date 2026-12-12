//! Persist a frozen pair once. Decode older pairs only at the storage boundary.
use super::{BindingError, Clip, Comparison, ComparisonRequest, ComparisonVote, id, store};
use sea_orm::{ConnectionTrait, FromQueryResult};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

/// Writes always include the fingerprint. Only the reader accepts a v22 pair.
#[derive(Serialize, Deserialize)]
pub(super) struct FrozenRecord {
    pub(super) request_hash: String,
    pub(super) clips: [Clip; 2],
}

#[derive(Deserialize)]
#[serde(untagged)]
enum StoredRecord {
    Current(FrozenRecord),
    V22([Clip; 2]),
}

#[derive(FromQueryResult)]
struct Row {
    id: String,
    run_id: String,
    record: String,
    vote: Option<String>,
    played_a: bool,
    played_b: bool,
}

impl Row {
    fn decode(self) -> Result<Comparison, BindingError> {
        let (request_hash, clips) =
            match serde_json::from_str(&self.record).map_err(|_| BindingError::InvalidData)? {
                StoredRecord::Current(record) => (Some(record.request_hash), record.clips),
                StoredRecord::V22(clips) => (None, clips),
            };
        Ok(Comparison {
            id: id(&self.id)?,
            run: self.run_id,
            request_hash,
            clips,
            played: [self.played_a, self.played_b],
            vote: match self.vote.as_deref() {
                Some("a") => Some(ComparisonVote::A),
                Some("b") => Some(ComparisonVote::B),
                Some("tie") => Some(ComparisonVote::Tie),
                None => None,
                _ => return Err(BindingError::InvalidData),
            },
        })
    }
}

pub(super) async fn load(
    db: &impl ConnectionTrait,
    project: &str,
    id: Uuid,
) -> Result<Comparison, BindingError> {
    Row::find_by_statement(store::statement(
        "SELECT id, run_id, record, vote, played_a, played_b FROM tts_comparisons
         WHERE project_id = ? AND id = ?",
        [project.into(), id.to_string().into()],
    ))
    .one(db)
    .await
    .map_err(|_| BindingError::ReadFailed)?
    .ok_or(BindingError::NotFound)?
    .decode()
}

pub(super) async fn history(
    db: &impl ConnectionTrait,
    project: &str,
    run: &str,
    target: &str,
    offset: u32,
) -> Result<(Option<Comparison>, bool), BindingError> {
    let rows = Row::find_by_statement(store::statement(
        "SELECT id, run_id, record, vote, played_a, played_b FROM tts_comparisons
         WHERE project_id = ? AND run_id = ? AND target = ?
         ORDER BY started_at DESC, rowid DESC LIMIT 2 OFFSET ?",
        [project.into(), run.into(), target.into(), offset.into()],
    ))
    .all(db)
    .await
    .map_err(|_| BindingError::ReadFailed)?;
    let older = rows.len() > 1;
    Ok((rows.into_iter().next().map(Row::decode).transpose()?, older))
}

/// Caller holds the records lock. An expired session can still own WAVs or
/// durable feedback. Neither may be attached to a new pair using the same ID.
pub(super) async fn create(
    db: &impl ConnectionTrait,
    root: &Path,
    uuid: Uuid,
    request: &ComparisonRequest,
    target: &str,
    frozen: &FrozenRecord,
) -> Result<Comparison, BindingError> {
    let project = &request.project_id;
    match load(db, project, uuid).await {
        Ok(existing) => return Ok(existing),
        Err(BindingError::NotFound) => {}
        Err(error) => return Err(error),
    }
    if tokio::fs::try_exists(root.join(uuid.simple().to_string()))
        .await
        .map_err(|_| BindingError::ReadFailed)?
    {
        return Err(BindingError::Conflict);
    }
    let record = serde_json::to_string(frozen).map_err(|_| BindingError::InvalidData)?;
    let inserted = db
        .execute_raw(store::statement(
            "INSERT INTO tts_comparisons (id, project_id, run_id, target, record)
         SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS
         (SELECT 1 FROM tts_feedback WHERE artifact IN (?, ?)) ON CONFLICT(id) DO NOTHING",
            [
                uuid.to_string().into(),
                project.as_str().into(),
                request.run_id.as_str().into(),
                target.into(),
                record.into(),
                frozen.clips[0].artifact.id.as_str().into(),
                frozen.clips[1].artifact.id.as_str().into(),
            ],
        ))
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    if inserted.rows_affected() == 0 {
        return Err(BindingError::Conflict);
    }
    load(db, project, uuid).await
}

#[cfg(test)]
mod tests {
    use super::super::{BindingTarget, tests::clips};
    use super::*;

    #[tokio::test]
    async fn a_new_pair_cannot_claim_orphan_audio_or_feedback() -> anyhow::Result<()> {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None).await?;
        let uuid = Uuid::new_v4();
        let frozen = FrozenRecord {
            request_hash: "new".into(),
            clips: clips(),
        };
        let request = ComparisonRequest {
            id: uuid.to_string(),
            project_id: "project".into(),
            run_id: "run".into(),
            target: BindingTarget::Narrator,
            voices: frozen
                .clips
                .iter()
                .map(|clip| clip.identity.voice.clone())
                .collect(),
            text: None,
        };
        let save = || create(&db, root.path(), uuid, &request, "narrator", &frozen);
        let dir = root.path().join(uuid.simple().to_string());
        tokio::fs::create_dir(&dir).await?;
        assert!(matches!(save().await, Err(BindingError::Conflict)));
        tokio::fs::remove_dir(&dir).await?;
        assert_eq!(save().await?.request_hash.as_deref(), Some("new"));
        store::adoption(&db, &frozen.clips[0].artifact).await?;
        assert_eq!(save().await?.id, uuid);
        let (saved, older) = history(&db, "project", "run", "narrator", 0).await?;
        assert!(!older);
        assert_eq!(saved.map(|pair| pair.id), Some(uuid));
        db.execute_raw(store::statement(
            "DELETE FROM tts_comparisons WHERE id = ?",
            [uuid.to_string().into()],
        ))
        .await?;
        assert!(matches!(save().await, Err(BindingError::Conflict)));
        assert!(matches!(
            load(&db, "project", uuid).await,
            Err(BindingError::NotFound)
        ));
        Ok(())
    }
}
