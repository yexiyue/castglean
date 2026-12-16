//! Resolve a new blind pair only after checking for a replay.
use super::{Clip, ComparisonRequest, SampleIdentity, SampleSide};
use crate::{
    database::entity::casting_input,
    engine::{self, ModelEntry, ResourceState},
    tts_routing::Artifact,
    voice_binding::{
        catalog, suggest,
        types::{BindingError, BindingTarget, StoredCastingInput, VoiceRef},
    },
    voices::studio,
};
use sea_orm::{DatabaseConnection, EntityTrait};
use uuid::Uuid;

fn select<'a>(voice: &VoiceRef, models: &'a [ModelEntry]) -> Option<&'a ModelEntry> {
    models.iter().find(|entry| {
        !entry.available_devices.is_empty()
            && entry.resource == ResourceState::Ready
            && voice.supported_by(entry)
            && match voice {
                VoiceRef::Preset { voice, .. } => {
                    entry.voice_catalog.iter().any(|preset| preset.id == *voice)
                }
                VoiceRef::Library { .. } => true,
            }
    })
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

pub(super) async fn clips(
    app: &tauri::AppHandle,
    db: &DatabaseConnection,
    uuid: Uuid,
    request: &ComparisonRequest,
    mut voices: [&VoiceRef; 2],
) -> Result<[Clip; 2], BindingError> {
    let snapshot = catalog::read(app.clone()).await?;
    let characters = suggest::current_character_digest(db, &request.project_id).await?;
    let suggestion = suggest::suggestion(
        db,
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
    let models = engine::commands::routing_models(app)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let text = match (&request.text, &suggestion.suggestion.audition) {
        (Some(value), _) => value.trim().to_owned(),
        (None, Some(passage)) => suggest::audition_text(app, db, &request.project_id, passage)
            .await?
            .chars()
            .take(120)
            .collect(),
        (None, None) => default_text(app, db, request)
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
    let clip = |side: SampleSide, voice: &VoiceRef, text: String| {
        let candidate = entry
            .voice_candidates
            .iter()
            .find(|candidate| candidate.voice == *voice)
            .ok_or(BindingError::InvalidVoiceRef)?;
        let model = select(voice, &models).ok_or(BindingError::InvalidVoiceRef)?;
        let source = voice
            .audition(model, model.available_devices[0], text)
            .ok_or(BindingError::InvalidVoiceRef)?;
        let artifact = Artifact::audition(
            app,
            format!("blind:{uuid}:{}", side.key()),
            request.project_id.clone(),
            &request.target,
            &source,
        )
        .ok_or(BindingError::InvalidVoiceRef)?;
        Ok::<_, BindingError>(Clip {
            request: source,
            artifact,
            identity: SampleIdentity {
                label: candidate.label.clone(),
                model: model.name.clone(),
                voice: voice.clone(),
            },
        })
    };
    Ok([
        clip(SampleSide::A, voices[0], text.clone())?,
        clip(SampleSide::B, voices[1], text)?,
    ])
}
