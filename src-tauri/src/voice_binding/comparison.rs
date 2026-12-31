//! A two-clip comparison freezes the actual synthesis requests and exposes
//! only side identities before an explicit vote.
use super::types::{BindingError, BindingTarget, VoiceRef};
use crate::{
    tts_routing::{self as routing, Artifact, Rating, store},
    voices::studio::{self, StudioRequest},
};
use sea_orm::{ConnectionTrait, DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod freeze;
mod records;
mod retention;
use records::{FrozenRecord, load};
pub(crate) use retention::reclaim;

#[derive(Default)]
pub(crate) struct ComparisonState {
    generation: tokio::sync::Mutex<()>,
    // Serializes creation with startup expiry without blocking new sessions on synthesis.
    records: tokio::sync::Mutex<()>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SampleSide {
    A,
    B,
}

impl SampleSide {
    fn index(self) -> usize {
        if self == Self::A { 0 } else { 1 }
    }

    fn key(self) -> &'static str {
        if self == Self::A { "a" } else { "b" }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ComparisonVote {
    A,
    B,
    Tie,
}

impl ComparisonVote {
    fn key(self) -> &'static str {
        match self {
            Self::A => "a",
            Self::B => "b",
            Self::Tie => "tie",
        }
    }

    fn evidence(self) -> [i32; 2] {
        match self {
            Self::A => [1, -1],
            Self::B => [-1, 1],
            Self::Tie => [0, 0],
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Clip {
    request: StudioRequest,
    artifact: Artifact,
    identity: SampleIdentity,
}

#[derive(Clone, Debug, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SampleIdentity {
    label: String,
    model: String,
    voice: VoiceRef,
}

#[derive(Debug)]
struct Comparison {
    id: Uuid,
    run: String,
    request_hash: Option<String>,
    clips: [Clip; 2],
    played: [bool; 2],
    vote: Option<ComparisonVote>,
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ComparisonView {
    id: String,
    clips: Vec<ComparisonClip>,
    vote: Option<ComparisonVote>,
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ComparisonClip {
    side: SampleSide,
    ready: bool,
    played: bool,
    identity: Option<SampleIdentity>,
    rating: Option<Rating>,
}

const SIDES: [SampleSide; 2] = [SampleSide::A, SampleSide::B];

fn root(app: &tauri::AppHandle) -> PathBuf {
    crate::storage::cache(app).join("tts-comparisons")
}

fn path(app: &tauri::AppHandle, id: Uuid, side: SampleSide) -> PathBuf {
    root(app)
        .join(id.simple().to_string())
        .join(format!("{}.wav", side.key()))
}

fn id(text: &str) -> Result<Uuid, BindingError> {
    Uuid::parse_str(text).map_err(|_| BindingError::InvalidData)
}

async fn view(
    app: &tauri::AppHandle,
    db: &impl ConnectionTrait,
    comparison: Comparison,
) -> Result<ComparisonView, BindingError> {
    let ready = readiness(app, comparison.id).await;
    project_view(db, comparison, ready).await
}

// Decode WAV files outside SQLite write transactions, once per side.
async fn readiness(app: &tauri::AppHandle, id: Uuid) -> [bool; 2] {
    let mut ready = [false; 2];
    for side in SIDES {
        ready[side.index()] = studio::casting::comparison_ready(path(app, id, side)).await;
    }
    ready
}

async fn project_view(
    db: &impl ConnectionTrait,
    comparison: Comparison,
    ready: [bool; 2],
) -> Result<ComparisonView, BindingError> {
    let mut clips = Vec::with_capacity(2);
    for (side, clip) in SIDES.into_iter().zip(comparison.clips) {
        clips.push(ComparisonClip {
            side,
            ready: ready[side.index()],
            played: comparison.played[side.index()],
            identity: comparison.vote.map(|_| clip.identity),
            rating: routing::rating(db, &clip.artifact.id)
                .await
                .map_err(|_| BindingError::ReadFailed)?,
        });
    }
    Ok(ComparisonView {
        id: comparison.id.to_string(),
        clips,
        vote: comparison.vote,
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_history(
    app: tauri::AppHandle,
    project_id: String,
    run_id: String,
    target: BindingTarget,
    offset: u32,
) -> Result<(Option<ComparisonView>, bool), BindingError> {
    let db = app.state::<DatabaseConnection>();
    let (comparison, has_older) = records::history(
        db.inner(),
        &project_id,
        &run_id,
        &routing::target_key(&target),
        offset,
    )
    .await?;
    let current = match comparison {
        Some(comparison) => Some(view(&app, db.inner(), comparison).await?),
        None => None,
    };
    Ok((current, has_older))
}

#[derive(Debug, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ComparisonRequest {
    id: String,
    project_id: String,
    run_id: String,
    target: BindingTarget,
    voices: Vec<VoiceRef>,
    text: Option<String>,
}

fn check_replay(
    stored: &Comparison,
    request: &ComparisonRequest,
    target: &str,
    hash: &str,
) -> Result<(), BindingError> {
    let matches = match &stored.request_hash {
        Some(request_hash) => request_hash == hash,
        None => stored.clips.iter().all(|clip| {
            request.voices.contains(&clip.identity.voice)
                && clip.artifact.target == target
                && request.text.as_ref().is_none_or(|text| {
                    matches!(&clip.request, StudioRequest::Audition { text: value, .. } if value == text.trim())
                })
        }),
    };
    if stored.run != request.run_id || !matches {
        return Err(BindingError::Conflict);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_create(
    app: tauri::AppHandle,
    request: ComparisonRequest,
) -> Result<ComparisonView, BindingError> {
    let uuid = id(&request.id)?;
    if request.voices.len() != 2 || request.voices[0] == request.voices[1] {
        return Err(BindingError::InvalidData);
    }
    let db = app.state::<DatabaseConnection>();
    let target = routing::target_key(&request.target);
    let mut voices = [&request.voices[0], &request.voices[1]];
    voices.sort_by_key(|voice| voice.key());
    let request_hash = crate::project::receipts::fingerprint(
        "tts_comparison_create",
        &(
            &request.project_id,
            &request.run_id,
            &target,
            &voices,
            request.text.as_deref().map(str::trim),
        ),
    )
    .map_err(|_| BindingError::InvalidData)?;
    match load(db.inner(), &request.project_id, uuid).await {
        Ok(stored) => {
            check_replay(&stored, &request, &target, &request_hash)?;
            return view(&app, db.inner(), stored).await;
        }
        Err(BindingError::NotFound) => {}
        Err(error) => return Err(error),
    }
    let clips = freeze::clips(&app, db.inner(), uuid, &request, voices).await?;
    let frozen = FrozenRecord {
        request_hash,
        clips,
    };
    let state = app.state::<ComparisonState>();
    let stored = {
        let _guard = state.records.lock().await;
        records::create(db.inner(), &root(&app), uuid, &request, &target, &frozen).await?
    };
    check_replay(&stored, &request, &target, &frozen.request_hash)?;
    view(&app, db.inner(), stored).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_generate(
    app: tauri::AppHandle,
    project_id: String,
    comparison_id: String,
) -> Result<ComparisonView, BindingError> {
    let uuid = id(&comparison_id)?;
    tauri::async_runtime::spawn(async move {
        let state = app.state::<ComparisonState>();
        let _guard = state.generation.lock().await;
        let db = app.state::<DatabaseConnection>();
        let comparison = load(db.inner(), &project_id, uuid).await?;
        for (side, clip) in SIDES.into_iter().zip(comparison.clips) {
            let file = path(&app, uuid, side);
            if studio::casting::comparison_ready(file.clone()).await {
                continue;
            }
            mark_played(db.inner(), &project_id, uuid, side, false).await?;
            if routing::revision(&app, &clip.artifact.backend, &clip.artifact.model).as_deref()
                != Some(clip.artifact.revision.as_str())
                || !clip.artifact.reference_matches(&app).await
            {
                continue;
            }
            // capture publishes with persist_noclobber. Only replace this failed cache entry.
            if let Err(error) = tokio::fs::remove_file(&file).await
                && error.kind() != std::io::ErrorKind::NotFound
            {
                continue;
            }
            let key = format!("blind-tts:{uuid}:{}:{}", side.key(), Uuid::new_v4());
            if studio::casting::generate(&app, &key, clip.request, &file, &CancellationToken::new())
                .await
                .is_err()
            {
                tracing::debug!(%uuid, side = side.key(), "comparison clip unavailable");
            }
        }
        view(&app, db.inner(), load(db.inner(), &project_id, uuid).await?).await
    })
    .await
    .map_err(|_| BindingError::ReadFailed)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_audio(
    app: tauri::AppHandle,
    project_id: String,
    comparison_id: String,
    side: SampleSide,
) -> Result<String, BindingError> {
    let uuid = id(&comparison_id)?;
    let db = app.state::<DatabaseConnection>();
    load(db.inner(), &project_id, uuid).await?;
    let file = path(&app, uuid, side);
    tauri::async_runtime::spawn_blocking(move || {
        studio::casting::load_normalized_audio(&app, &file)
    })
    .await
    .map_err(|_| BindingError::ReadFailed)?
    .map_err(|_| BindingError::NotFound)
}

async fn mark_played(
    db: &impl ConnectionTrait,
    project: &str,
    uuid: Uuid,
    side: SampleSide,
    played: bool,
) -> Result<(), BindingError> {
    let update = match side {
        SampleSide::A => "UPDATE tts_comparisons SET played_a = ? WHERE id = ? AND project_id = ?",
        SampleSide::B => "UPDATE tts_comparisons SET played_b = ? WHERE id = ? AND project_id = ?",
    };
    let result = db
        .execute_raw(store::statement(
            update,
            [played.into(), uuid.to_string().into(), project.into()],
        ))
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    if result.rows_affected() == 0 {
        return Err(BindingError::NotFound);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_played(
    app: tauri::AppHandle,
    project_id: String,
    comparison_id: String,
    side: SampleSide,
    audio_id: String,
) -> Result<(), BindingError> {
    let uuid = id(&comparison_id)?;
    let file = path(&app, uuid, side);
    let playback = app.clone();
    let active = tauri::async_runtime::spawn_blocking(move || {
        studio::casting::active_normalized_audio(&playback, &audio_id, &file)
    })
    .await
    .map_err(|_| BindingError::ReadFailed)?;
    if !active {
        return Err(BindingError::NotFound);
    }
    mark_played(
        app.state::<DatabaseConnection>().inner(),
        &project_id,
        uuid,
        side,
        true,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_vote(
    app: tauri::AppHandle,
    project_id: String,
    comparison_id: String,
    vote: ComparisonVote,
    ballot_id: String,
) -> Result<ComparisonView, BindingError> {
    let uuid = id(&comparison_id)?;
    let ballot_id = id(&ballot_id)?.to_string();
    let db = app.state::<DatabaseConnection>();
    let ready = readiness(&app, uuid).await;
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let comparison =
        record_vote(&tx, &project_id, uuid, vote, &ballot_id, ready == [true; 2]).await?;
    commit_feedback(&app, tx, comparison, ready).await
}

async fn commit_feedback(
    app: &tauri::AppHandle,
    tx: sea_orm::DatabaseTransaction,
    comparison: Comparison,
    ready: [bool; 2],
) -> Result<ComparisonView, BindingError> {
    let receipt = project_view(&tx, comparison, ready).await?;
    tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
    routing::preferences_changed(app);
    Ok(receipt)
}

async fn record_vote(
    tx: &impl ConnectionTrait,
    project_id: &str,
    uuid: Uuid,
    vote: ComparisonVote,
    ballot_id: &str,
    ready: bool,
) -> Result<Comparison, BindingError> {
    let inserted = tx
        .execute_raw(store::statement(
            "INSERT INTO tts_comparison_ballots (id, comparison_id, vote)
         SELECT ?, id, ? FROM tts_comparisons WHERE id = ? AND project_id = ?
         AND played_a = 1 AND played_b = 1 AND ? ON CONFLICT(id) DO NOTHING",
            [
                ballot_id.into(),
                vote.key().into(),
                uuid.to_string().into(),
                project_id.into(),
                ready.into(),
            ],
        ))
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    if inserted.rows_affected() == 0 {
        let replay = tx.query_one_raw(store::statement(
            "SELECT 1 FROM tts_comparison_ballots WHERE id = ? AND comparison_id = ? AND vote = ?",
            [ballot_id.into(), uuid.to_string().into(), vote.key().into()],
        )).await.map_err(|_| BindingError::ReadFailed)?;
        if replay.is_none() {
            return Err(BindingError::Conflict);
        }
        return load(tx, project_id, uuid).await;
    }
    tx.execute_raw(store::statement(
        "UPDATE tts_comparisons SET vote = ? WHERE id = ?",
        [vote.key().into(), uuid.to_string().into()],
    ))
    .await
    .map_err(|_| BindingError::WriteFailed)?;
    let comparison = load(tx, project_id, uuid).await?;
    for (clip, outcome) in comparison.clips.iter().zip(vote.evidence()) {
        store::compare(tx, &clip.artifact, outcome)
            .await
            .map_err(|_| BindingError::WriteFailed)?;
    }
    Ok(comparison)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn tts_comparison_rate(
    app: tauri::AppHandle,
    project_id: String,
    comparison_id: String,
    side: SampleSide,
    rating: Option<Rating>,
) -> Result<ComparisonView, BindingError> {
    let uuid = id(&comparison_id)?;
    let ready = readiness(&app, uuid).await;
    if !ready[side.index()] {
        return Err(BindingError::InvalidData);
    }
    let db = app.state::<DatabaseConnection>();
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    crate::project::store::lock(&tx, &project_id)
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    let comparison = load(&tx, &project_id, uuid).await?;
    if !comparison.played[side.index()] {
        return Err(BindingError::InvalidData);
    }
    routing::rate(&tx, &comparison.clips[side.index()].artifact, rating)
        .await
        .map_err(|_| BindingError::WriteFailed)?;
    commit_feedback(&app, tx, comparison, ready).await
}

pub(super) async fn adoption_artifact(
    db: &impl ConnectionTrait,
    project: &str,
    run: &str,
    target: &BindingTarget,
    voice: &VoiceRef,
    comparison_id: &str,
    side: SampleSide,
) -> Result<Artifact, BindingError> {
    let comparison = load(db, project, id(comparison_id)?).await?;
    let [a, b] = comparison.clips;
    let clip = match side {
        SampleSide::A => a,
        SampleSide::B => b,
    };
    if comparison.vote.is_none()
        || comparison.run != run
        || clip.artifact.target != routing::target_key(target)
        || &clip.identity.voice != voice
    {
        return Err(BindingError::InvalidData);
    }
    Ok(clip.artifact)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{engine, voices::studio::VoiceSelection};

    pub(super) fn clips() -> [Clip; 2] {
        ["first", "second"].map(|voice| Clip {
            request: StudioRequest::Audition {
                book: None,
                backend: "kokoro".into(),
                model: "test".into(),
                device: engine::InferenceDevice::Cpu,
                voice: VoiceSelection::Preset {
                    voice: voice.into(),
                },
                text: "同一段文字。".into(),
                style: None,
            },
            artifact: Artifact {
                reference_fingerprint: None,
                id: voice.into(),
                project: "project".into(),
                target: "narrator".into(),
                language: routing::Language::Chinese,
                backend: "kokoro".into(),
                model: "test".into(),
                revision: "v1".into(),
                voice: voice.into(),
            },
            identity: SampleIdentity {
                label: voice.into(),
                model: "test".into(),
                voice: VoiceRef::Preset {
                    backend: "kokoro".into(),
                    model: "test".into(),
                    voice: voice.into(),
                },
            },
        })
    }

    #[test]
    fn create_replay_checks_frozen_intent_without_resolving_inventory() {
        let clips = clips();
        let uuid = Uuid::new_v4();
        let mut request = ComparisonRequest {
            id: uuid.to_string(),
            project_id: "project".into(),
            run_id: "run".into(),
            target: BindingTarget::Narrator,
            voices: clips
                .iter()
                .rev()
                .map(|clip| clip.identity.voice.clone())
                .collect(),
            text: None,
        };
        let stored = Comparison {
            id: uuid,
            run: "run".into(),
            request_hash: Some("original".into()),
            clips,
            played: [false, false],
            vote: None,
        };
        assert!(check_replay(&stored, &request, "narrator", "original").is_ok());
        request.text = Some("不同的文本".into());
        assert!(matches!(
            check_replay(&stored, &request, "narrator", "different"),
            Err(BindingError::Conflict)
        ));
    }

    #[tokio::test]
    async fn adoption_resolves_the_explicit_comparison_and_side() -> anyhow::Result<()> {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None).await?;
        let original_id = Uuid::new_v4();
        let newer_id = Uuid::new_v4();
        let voice = clips()[0].identity.voice.clone();
        for uuid in [original_id, newer_id] {
            let mut clips = clips();
            clips[0].artifact.id = uuid.to_string();
            let record = if uuid == original_id {
                serde_json::to_string(&clips)?
            } else {
                serde_json::to_string(&FrozenRecord {
                    request_hash: "newer".into(),
                    clips,
                })?
            };
            db.execute_raw(store::statement(
                "INSERT INTO tts_comparisons (id, project_id, run_id, target, record, vote)
                 VALUES (?, 'project', 'run', 'narrator', ?, 'a')",
                [uuid.to_string().into(), record.into()],
            ))
            .await?;
            let loaded = load(&db, "project", uuid).await?;
            assert_eq!(
                loaded.request_hash.as_deref(),
                (uuid == newer_id).then_some("newer")
            );
            assert_eq!(loaded.clips[0].artifact.id, uuid.to_string());
        }
        let target = BindingTarget::Narrator;
        let original = original_id.to_string();
        let artifact = adoption_artifact(
            &db,
            "project",
            "run",
            &target,
            &voice,
            &original,
            SampleSide::A,
        )
        .await?;
        assert_eq!(artifact.id, original);
        assert!(
            adoption_artifact(
                &db,
                "project",
                "run",
                &target,
                &voice,
                &original,
                SampleSide::B
            )
            .await
            .is_err()
        );
        assert!(
            adoption_artifact(
                &db,
                "project",
                "other-run",
                &target,
                &voice,
                &original,
                SampleSide::A
            )
            .await
            .is_err()
        );
        Ok(())
    }

    #[tokio::test]
    async fn late_ballot_replay_keeps_the_newer_choice_and_updates_both_sides() -> anyhow::Result<()>
    {
        let (root, db, project) = crate::project::test_support::fixture().await;
        crate::project::store::save(&db, root.path(), &project, None).await?;
        let uuid = Uuid::new_v4();
        let clips = clips();
        db.execute_raw(store::statement(
            "INSERT INTO tts_comparisons (id, project_id, run_id, target, record, played_a, played_b)
             VALUES (?, 'project', 'run', 'narrator', ?, 1, 0)",
            [uuid.to_string().into(), serde_json::to_string(&clips)?.into()],
        )).await?;
        let a = "first-ballot";
        let b = "second-ballot";
        assert!(matches!(
            record_vote(&db, "project", uuid, ComparisonVote::A, a, true).await,
            Err(BindingError::Conflict)
        ));
        mark_played(&db, "project", uuid, SampleSide::B, true).await?;
        assert!(matches!(
            record_vote(&db, "project", uuid, ComparisonVote::A, a, false).await,
            Err(BindingError::Conflict)
        ));
        assert_eq!(
            record_vote(&db, "project", uuid, ComparisonVote::A, a, true)
                .await?
                .vote,
            Some(ComparisonVote::A)
        );
        assert_eq!(
            record_vote(&db, "project", uuid, ComparisonVote::B, b, true)
                .await?
                .vote,
            Some(ComparisonVote::B)
        );
        assert_eq!(
            record_vote(&db, "project", uuid, ComparisonVote::A, a, false)
                .await?
                .vote,
            Some(ComparisonVote::B)
        );
        let obs = routing::Observations::load(&db, routing::Language::Chinese).await?;
        assert!(obs.quality("project", "narrator", &clips[0].identity.voice, "v1") < 0.0);
        assert!(obs.quality("project", "narrator", &clips[1].identity.voice, "v1") > 0.0);
        Ok(())
    }
}
