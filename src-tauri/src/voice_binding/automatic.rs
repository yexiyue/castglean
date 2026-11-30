//! Assign voices to the chapter targets identified by the listening planner.
use super::{catalog::CatalogView, store, types::*};

use sea_orm::{DatabaseConnection, TransactionTrait};

impl store::BindingView {
    pub(crate) fn superseded_by_book_narrator(&self, preferred: &VoiceRef) -> bool {
        self.target == BindingTarget::Narrator
            && matches!(self.origin, Some(BindingOrigin::Automatic { .. }))
            && self.voice.as_ref().is_some_and(|old| old != preferred)
    }
}

pub(crate) async fn fill_missing(
    db: &DatabaseConnection,
    source: &crate::chapter_analysis::SourceBinding,
    run_id: &str,
    mut targets: Vec<BindingTarget>,
    choices: &[VoiceRef],
    narrator: Option<&VoiceRef>,
) -> Result<(), BindingError> {
    let catalog = CatalogView::from_parts(
        [],
        choices.iter().filter_map(|voice| match voice {
            VoiceRef::Preset {
                backend,
                model,
                voice,
            } => Some((backend.clone(), model.clone(), voice.clone())),
            _ => None,
        }),
    );
    let project_id = source.project_id.as_str();
    let tx = db.begin().await.map_err(|_| BindingError::WriteFailed)?;
    let revision = crate::project::store::lock(&tx, project_id)
        .await
        .map_err(|_| BindingError::NotFound)?;
    if &crate::chapter_analysis::analysis_binding(&tx, project_id, &source.chapter_id)
        .await
        .map_err(|_| BindingError::InvalidTarget)?
        != source
    {
        return Err(BindingError::Conflict);
    }
    let bindings = store::bindings(&tx, project_id).await?;
    // Reserve the requested narrator before assigning other speakers. A replaced
    // automatic voice is available again unless another binding still uses it.
    let preferred_narrator = narrator.filter(|_| targets.contains(&BindingTarget::Narrator));
    if preferred_narrator.is_some() {
        targets.sort_by_key(|target| *target != BindingTarget::Narrator);
    }
    let replace = |binding: &store::BindingView| {
        preferred_narrator.is_some_and(|voice| binding.superseded_by_book_narrator(voice))
    };
    let mut used: Vec<_> = bindings
        .iter()
        .filter(|binding| !replace(binding))
        .filter_map(|b| b.voice.as_ref().map(VoiceRef::key))
        .collect();
    for target in targets {
        let current = bindings.iter().find(|b| b.target == target);
        if current.is_some_and(|binding| binding.voice.is_some() && !replace(binding)) {
            continue;
        }
        let voice = if let Some(preferred) = preferred_narrator
            && target == BindingTarget::Narrator
        {
            choices.iter().find(|voice| *voice == preferred)
        } else {
            choices.iter().find(|voice| !used.contains(&voice.key()))
        }
        .ok_or(BindingError::InvalidVoiceRef)?;
        let edit = store::BindingEdit::Bind {
            voice: voice.clone(),
            origin: BindingOrigin::Automatic {
                run_id: run_id.into(),
            },
        };
        validate_voice_ref(voice)?;
        let binding_revision = current.map_or(0, |binding| binding.revision);
        let fingerprint =
            store::binding_fingerprint(project_id, &target, revision, binding_revision, &edit)?;
        store::apply_locked(
            &tx,
            project_id,
            &target,
            &uuid::Uuid::new_v4().to_string(),
            binding_revision,
            &catalog,
            edit,
            &fingerprint,
        )
        .await?;
        used.push(voice.key());
    }
    tx.commit().await.map_err(|_| BindingError::WriteFailed)
}

pub(crate) async fn ready_presets(
    app: &tauri::AppHandle,
    device: Option<crate::chapter_audio::ChapterAudioDeviceChoice>,
) -> Result<Vec<VoiceRef>, BindingError> {
    use crate::{
        chapter_audio as audio,
        engine::{self, ResourceState},
    };
    let models = engine::commands::list_models(app.clone(), None, None)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    let mut choices = Vec::new();
    for entry in models {
        if !matches!(entry.resource, ResourceState::Ready)
            || !entry.capabilities.preset
            || audio::plan::SynthesisDevice::for_model(app, device, &entry).is_err()
        {
            continue;
        }
        for voice in entry.voice_catalog {
            choices.push(VoiceRef::Preset {
                backend: entry.backend.clone(),
                model: entry.model.clone(),
                voice: voice.id,
            });
        }
    }
    Ok(choices)
}
