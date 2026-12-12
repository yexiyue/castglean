//! A two-clip comparison freezes the actual synthesis requests and exposes
//! only side identities before an explicit vote.
use super::{
    catalog, suggest,
    types::{BindingError, BindingTarget, StoredCastingInput, VoiceRef},
};
use crate::{
    database::entity::casting_input,
    engine::{self, ModelEntry, ResourceState},
    tts_routing::{self as routing, Artifact, Rating, store},
    voices::studio::{self, StudioRequest, VoiceSelection},
};
use sea_orm::{ConnectionTrait, DatabaseConnection, EntityTrait, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::Manager;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct ComparisonGeneration(tokio::sync::Mutex<()>);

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

#[derive(Debug, Serialize, Deserialize)]
#[serde(untagged)]
enum ComparisonRecord {
    Current {
        request_hash: String,
        clips: [Clip; 2],
    },
    Legacy([Clip; 2]),
}

impl ComparisonRecord {
    fn clips(&self) -> &[Clip; 2] {
        match self {
            Self::Current { clips, .. } | Self::Legacy(clips) => clips,
        }
    }
}

#[derive(Debug)]
struct Comparison {
    id: Uuid,
    run: String,
    record: ComparisonRecord,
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

fn decode(row: sea_orm::QueryResult) -> Result<Comparison, BindingError> {
    let read = |_| BindingError::ReadFailed;
    let record: String = row.try_get("", "record").map_err(read)?;
    let vote: Option<String> = row.try_get("", "vote").map_err(read)?;
    Ok(Comparison {
        id: id(&row.try_get::<String>("", "id").map_err(read)?)?,
        run: row.try_get("", "run_id").map_err(read)?,
        record: serde_json::from_str(&record).map_err(|_| BindingError::InvalidData)?,
        played: [
            row.try_get("", "played_a").map_err(read)?,
            row.try_get("", "played_b").map_err(read)?,
        ],
        vote: match vote.as_deref() {
            Some("a") => Some(ComparisonVote::A),
            Some("b") => Some(ComparisonVote::B),
            Some("tie") => Some(ComparisonVote::Tie),
            None => None,
            _ => return Err(BindingError::InvalidData),
        },
    })
}

async fn load(
    db: &impl ConnectionTrait,
    project: &str,
    id: Uuid,
) -> Result<Comparison, BindingError> {
    let row = db
        .query_one_raw(store::statement(
            "SELECT id, run_id, record, vote, played_a, played_b FROM tts_comparisons
         WHERE project_id = ? AND id = ?",
            [project.into(), id.to_string().into()],
        ))
        .await
        .map_err(|_| BindingError::ReadFailed)?
        .ok_or(BindingError::NotFound)?;
    decode(row)
}

async fn view(
    app: &tauri::AppHandle,
    db: &impl ConnectionTrait,
    comparison: Comparison,
) -> Result<ComparisonView, BindingError> {
    let mut clips = Vec::with_capacity(2);
    for side in SIDES {
        let clip = &comparison.record.clips()[side.index()];
        clips.push(ComparisonClip {
            side,
            ready: studio::casting::comparison_ready(path(app, comparison.id, side)).await,
            played: comparison.played[side.index()],
            identity: comparison.vote.map(|_| clip.identity.clone()),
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
    let rows = db
        .query_all_raw(store::statement(
            "SELECT id, run_id, record, vote, played_a, played_b FROM tts_comparisons
         WHERE project_id = ? AND run_id = ? AND target = ?
         ORDER BY started_at DESC, rowid DESC LIMIT 2 OFFSET ?",
            [
                project_id.into(),
                run_id.into(),
                routing::target_key(&target).into(),
                offset.into(),
            ],
        ))
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let has_older = rows.len() > 1;
    let current = match rows.into_iter().next() {
        Some(row) => Some(view(&app, db.inner(), decode(row)?).await?),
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

fn select<'a>(
    voice: &VoiceRef,
    models: &'a [ModelEntry],
) -> Option<(&'a ModelEntry, VoiceSelection)> {
    let model = models
        .iter()
        .filter(|entry| {
            !entry.available_devices.is_empty() && entry.resource == ResourceState::Ready
        })
        .find(|entry| match voice {
            VoiceRef::Preset {
                backend,
                model,
                voice,
            } => {
                entry.backend == *backend
                    && entry.model == *model
                    && entry.voice_catalog.iter().any(|preset| preset.id == *voice)
            }
            VoiceRef::Library { .. } => entry.capabilities.reference_cloning,
        })?;
    let selection = match voice {
        VoiceRef::Preset { voice, .. } => VoiceSelection::Preset {
            voice: voice.clone(),
        },
        VoiceRef::Library { id } => VoiceSelection::Library { id: id.clone() },
    };
    Some((model, selection))
}

async fn default_text(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    request: &ComparisonRequest,
) -> Option<String> {
    let row = casting_input::Entity::find_by_id(&request.run_id)
        .one(db)
        .await
        .ok()
        .flatten()?;
    let input: StoredCastingInput = serde_json::from_value(row.content).ok()?;
    let root = crate::chapter_audio::store::sources_root(&crate::storage::data(app));
    let key = match &request.target {
        BindingTarget::Character { character_id } => Some(character_id.clone()),
        BindingTarget::Narrator => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        let evidence =
            crate::chapter_analysis::read_frozen_evidence(&root, &input.evidence_sources).ok()?;
        let candidates = if let Some(key) = key.as_deref() {
            evidence.get(key)?
        } else {
            evidence.values().find(|items| !items.is_empty())?
        };
        candidates
            .first()
            .map(|item| item.trim().chars().take(120).collect())
    })
    .await
    .ok()
    .flatten()
}

fn check_replay(
    stored: &Comparison,
    request: &ComparisonRequest,
    target: &str,
    hash: &str,
) -> Result<(), BindingError> {
    let matches = match &stored.record {
        ComparisonRecord::Current { request_hash, .. } => request_hash == hash,
        ComparisonRecord::Legacy(clips) => clips.iter().all(|clip| {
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
    let snapshot = catalog::read(app.clone()).await?;
    let characters = suggest::current_character_digest(db.inner(), &request.project_id).await?;
    let suggestion = suggest::suggestion(
        db.inner(),
        &request.project_id,
        Some(&request.run_id),
        &characters,
        &snapshot.digest(),
    )
    .await?
    .filter(|suggestion| !suggestion.characters_stale)
    .ok_or(BindingError::NotFound)?;
    let entry =
        suggest::suggested_entry(&suggestion, &request.target).ok_or(BindingError::NotFound)?;
    let models = engine::commands::routing_models(app.clone())
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let text = match &request.text {
        Some(value) => value.trim().to_owned(),
        None => default_text(&app, db.inner(), &request)
            .await
            .filter(|text| !text.is_empty())
            .unwrap_or_else(|| "山风吹过松林，星光照亮归途。".into()),
    };
    if text.chars().count() > 120 || studio::commands::validate_text(&text).is_err() {
        return Err(BindingError::InvalidData);
    }
    // Independent salt prevents the caller's chosen request ID from controlling which plays first.
    if Uuid::new_v4().as_bytes()[0] & 1 == 1 {
        voices.swap(0, 1);
    }
    let mut clips = Vec::with_capacity(2);
    for (side, voice) in SIDES.into_iter().zip(voices) {
        let candidate = entry
            .voice_candidates
            .iter()
            .find(|candidate| candidate.voice == *voice)
            .ok_or(BindingError::InvalidVoiceRef)?;
        let (model, selection) = select(voice, &models).ok_or(BindingError::InvalidVoiceRef)?;
        let source = StudioRequest::Audition {
            backend: model.backend.clone(),
            model: model.model.clone(),
            device: model.available_devices[0],
            voice: selection,
            text: text.clone(),
            style: None,
        };
        let artifact = Artifact::audition(
            &app,
            format!("blind:{uuid}:{}", side.key()),
            request.project_id.clone(),
            &request.target,
            &source,
        )
        .ok_or(BindingError::InvalidVoiceRef)?;
        clips.push(Clip {
            request: source,
            artifact,
            identity: SampleIdentity {
                label: candidate.label.clone(),
                model: model.name.clone(),
                voice: voice.clone(),
            },
        });
    }
    let record = serde_json::to_string(&ComparisonRecord::Current {
        request_hash: request_hash.clone(),
        clips: clips.try_into().map_err(|_| BindingError::InvalidData)?,
    })
    .map_err(|_| BindingError::InvalidData)?;
    db.execute_raw(store::statement(
        "INSERT INTO tts_comparisons (id, project_id, run_id, target, record)
         VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
        [
            uuid.to_string().into(),
            request.project_id.clone().into(),
            request.run_id.clone().into(),
            target.clone().into(),
            record.into(),
        ],
    ))
    .await
    .map_err(|_| BindingError::WriteFailed)?;
    let stored = load(db.inner(), &request.project_id, uuid).await?;
    check_replay(&stored, &request, &target, &request_hash)?;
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
        let state = app.state::<ComparisonGeneration>();
        let _guard = state.0.lock().await;
        let db = app.state::<DatabaseConnection>();
        let comparison = load(db.inner(), &project_id, uuid).await?;
        for side in SIDES {
            let file = path(&app, uuid, side);
            if studio::casting::comparison_ready(file.clone()).await {
                continue;
            }
            mark_played(db.inner(), &project_id, uuid, side, false).await?;
            let clip = &comparison.record.clips()[side.index()];
            if routing::revision(&app, &clip.artifact.backend, &clip.artifact.model).as_deref()
                != Some(clip.artifact.revision.as_str())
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
            if studio::casting::generate(
                &app,
                &key,
                clip.request.clone(),
                &file,
                &CancellationToken::new(),
            )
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
    let capture_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        studio::casting::load_normalized_audio(&capture_app, &file)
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
    if !studio::casting::active_normalized_audio(&app, &audio_id, &file) {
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
    let ready = studio::casting::comparison_ready(path(&app, uuid, SampleSide::A)).await
        && studio::casting::comparison_ready(path(&app, uuid, SampleSide::B)).await;
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let comparison = record_vote(&tx, &project_id, uuid, vote, &ballot_id, ready).await?;
    commit_feedback(&app, tx, comparison).await
}

async fn commit_feedback(
    app: &tauri::AppHandle,
    tx: sea_orm::DatabaseTransaction,
    comparison: Comparison,
) -> Result<ComparisonView, BindingError> {
    let receipt = view(app, &tx, comparison).await?;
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
    for (clip, outcome) in comparison.record.clips().iter().zip(vote.evidence()) {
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
    if !studio::casting::comparison_ready(path(&app, uuid, side)).await {
        return Err(BindingError::InvalidData);
    }
    let db = app.state::<DatabaseConnection>();
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let comparison = load(&tx, &project_id, uuid).await?;
    if !comparison.played[side.index()] {
        return Err(BindingError::InvalidData);
    }
    routing::rate(
        &tx,
        &comparison.record.clips()[side.index()].artifact,
        rating,
    )
    .await
    .map_err(|_| BindingError::WriteFailed)?;
    commit_feedback(&app, tx, comparison).await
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
    let clip = &comparison.record.clips()[side.index()];
    if comparison.vote.is_none()
        || comparison.run != run
        || clip.artifact.target != routing::target_key(target)
        || &clip.identity.voice != voice
    {
        return Err(BindingError::InvalidData);
    }
    Ok(clip.artifact.clone())
}

pub(crate) async fn reclaim(app: tauri::AppHandle) {
    const RETAIN: std::time::Duration = std::time::Duration::from_secs(14 * 24 * 60 * 60);
    let generation = app.state::<ComparisonGeneration>();
    let _guard = generation.0.lock().await;
    let db = app.state::<DatabaseConnection>();
    if db
        .execute_raw(store::statement(
            "DELETE FROM tts_comparisons WHERE started_at < unixepoch() - ?",
            [(RETAIN.as_secs() as i64).into()],
        ))
        .await
        .is_err()
    {
        return;
    }
    let Ok(mut entries) = tokio::fs::read_dir(root(&app)).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let name = entry.file_name();
        if name
            .to_str()
            .and_then(|name| Uuid::parse_str(name).ok())
            .is_none()
        {
            continue;
        }
        let Ok(kind) = entry.file_type().await else {
            continue;
        };
        if !kind.is_dir() {
            continue;
        }
        let expired = entry
            .metadata()
            .await
            .ok()
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|modified| modified.elapsed().ok())
            .is_some_and(|age| age > RETAIN);
        if expired {
            let _ = tokio::fs::remove_dir_all(entry.path()).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn clips() -> [Clip; 2] {
        ["first", "second"].map(|voice| Clip {
            request: StudioRequest::Audition {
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
            record: ComparisonRecord::Current {
                request_hash: "original".into(),
                clips,
            },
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
        let mut clips = clips();
        let voice = clips[0].identity.voice.clone();
        for uuid in [original_id, newer_id] {
            clips[0].artifact.id = uuid.to_string();
            db.execute_raw(store::statement(
                "INSERT INTO tts_comparisons (id, project_id, run_id, target, record, vote)
                 VALUES (?, 'project', 'run', 'narrator', ?, 'a')",
                [
                    uuid.to_string().into(),
                    serde_json::to_string(&clips)?.into(),
                ],
            ))
            .await?;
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
