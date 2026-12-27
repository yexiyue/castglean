//! Resolve a manual choice or one explicit audition before it becomes a binding.
use super::{
    catalog::{self, CatalogView},
    store::{BindingEdit, BindingWrite},
    suggest,
    types::{BindingError, BindingOrigin, BindingTarget, CloneRoute, VoiceRef},
};
use crate::{
    engine::EngineState,
    project::receipts::CommandResult,
    tts_routing::{self, Artifact},
    voices::VoiceState,
};
use sea_orm::{DatabaseConnection, DatabaseTransaction};
use serde::{Deserialize, Serialize};
use tauri::Manager;

/// Manual binding command payload; suggestion adoption is a separate command.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ManualBindingEdit {
    Bind {
        voice: VoiceRef,
    },
    BindClone {
        voice: VoiceRef,
        backend: String,
        model: String,
    },
    BindVersions {
        voice: VoiceRef,
        backend: String,
        model: String,
        expected: u32,
        emotions: bool,
    },
    Unbind,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub(crate) enum BindingAdoptionSource {
    Preview {
        preview_id: String,
    },
    Comparison {
        comparison_id: String,
        side: super::comparison::SampleSide,
    },
}

// Both user-confirmed paths resolve against the same catalog snapshot as
// the write. Publish only after commit, never from the receipt replay path.
fn application<'a>(view: &'a CatalogView, edit: &BindingEdit) -> Option<(String, &'a str, bool)> {
    match edit {
        BindingEdit::Bind {
            voice: voice @ VoiceRef::Library { id },
            clone_route,
            ..
        } => view
            .fingerprint(voice)
            .map(|fp| (id.clone(), fp, clone_route.is_some())),
        _ => None,
    }
}

pub(super) async fn manual(
    app: &tauri::AppHandle,
    write: BindingWrite<'_>,
    edit: ManualBindingEdit,
) -> Result<CommandResult, BindingError> {
    let db = app.state::<DatabaseConnection>();
    let voices = app.state::<VoiceState>();
    let _guard = voices.binding_changes.lock().await;
    if let Some(receipt) = write.replay(db.inner()).await? {
        return Ok(receipt);
    }
    let origin = BindingOrigin::Manual;
    let (expected, emotions) = match &edit {
        ManualBindingEdit::BindVersions {
            expected, emotions, ..
        } => (Some(*expected), *emotions),
        _ => (None, false),
    };
    let edit = match edit {
        ManualBindingEdit::Bind { voice } => BindingEdit::Bind {
            voice,
            clone_route: None,
            origin,
        },
        ManualBindingEdit::BindClone {
            voice,
            backend,
            model,
        }
        | ManualBindingEdit::BindVersions {
            voice,
            backend,
            model,
            ..
        } => {
            let VoiceRef::Library { id } = &voice else {
                return Err(BindingError::InvalidVoiceRef);
            };
            let asset = VoiceState::reference(app, id)
                .await
                .ok_or(BindingError::InvalidVoiceRef)?;
            let registry = app
                .state::<EngineState>()
                .registry()
                .map_err(|_| BindingError::ReadFailed)?;
            let versions = crate::voices::versions::freeze_for_binding(
                app.clone(),
                asset.clone(),
                expected,
                emotions,
                backend.clone(),
                model.clone(),
            )
            .await
            .map_err(|e| {
                if e == "conflict" {
                    BindingError::Conflict
                } else {
                    BindingError::InvalidVoiceRef
                }
            })?;
            let route =
                CloneRoute::confirm_versions(&registry, &asset, &backend, &model, versions)?;
            BindingEdit::Bind {
                voice,
                clone_route: Some(Box::new(route)),
                origin,
            }
        }
        ManualBindingEdit::Unbind => BindingEdit::Unbind { origin },
    };
    let catalog = catalog::read(app.clone()).await?;
    let view = CatalogView::from_snapshot(&catalog);
    let application = application(&view, &edit);
    let narrator = matches!(write.target, BindingTarget::Narrator);
    let result = write.apply(db.inner(), &view, edit).await?;
    if let Some((id, fingerprint, confirmed)) = application {
        crate::telemetry::cloning::applied(app, &id, fingerprint, narrator, confirmed);
    }
    Ok(result)
}

impl BindingAdoptionSource {
    async fn resolve(
        self,
        tx: &DatabaseTransaction,
        write: &BindingWrite<'_>,
        run_id: &str,
        voice: &VoiceRef,
        previews: Vec<suggest::auditions::Preview>,
    ) -> Result<Artifact, BindingError> {
        match self {
            Self::Comparison {
                comparison_id,
                side,
            } => {
                super::comparison::adoption_artifact(
                    tx,
                    write.project_id,
                    run_id,
                    write.target,
                    voice,
                    &comparison_id,
                    side,
                )
                .await
            }
            Self::Preview { preview_id } => {
                preview_artifact(previews, &preview_id, write.target, voice)
            }
        }
    }
}

fn preview_artifact(
    previews: Vec<suggest::auditions::Preview>,
    preview_id: &str,
    target: &BindingTarget,
    voice: &VoiceRef,
) -> Result<Artifact, BindingError> {
    previews
        .into_iter()
        .find(|preview| {
            preview.id == preview_id
                && &preview.target == target
                && preview.voice.as_ref() == Some(voice)
                && preview.status == suggest::auditions::PreviewStatus::Available
        })
        .and_then(|preview| preview.feedback)
        .filter(|clip| clip.id.strip_prefix("casting:") == Some(preview_id))
        .ok_or(BindingError::InvalidData)
}

/// An explicit adoption must match the chosen clip even if a different model
/// has become the first recommendation. A direct bind can stay unconfirmed.
fn approved_route(
    registry: &talechime::Registry,
    project: &str,
    target: &BindingTarget,
    voice: &VoiceRef,
    asset: Option<&talechime::VoiceAsset>,
    clip: &Artifact,
) -> Result<Option<CloneRoute>, BindingError> {
    if clip.project != project || clip.target != tts_routing::target_key(target) {
        return Err(BindingError::InvalidData);
    }
    match voice {
        VoiceRef::Library { id } => {
            let asset = asset
                .filter(|a| a.id() == id)
                .ok_or(BindingError::InvalidVoiceRef)?;
            if clip.voice != voice.key()
                || clip.reference_fingerprint.as_deref() != Some(asset.fingerprint())
            {
                return Err(BindingError::InvalidData);
            }
            let route = CloneRoute::confirm(registry, asset, &clip.backend, &clip.model)?;
            if route.revision != clip.revision {
                return Err(BindingError::InvalidVoiceRef);
            }
            Ok(Some(route))
        }
        VoiceRef::Preset {
            backend,
            model,
            voice,
        } => {
            if clip.backend != *backend
                || clip.model != *model
                || clip.voice != *voice
                || clip.reference_fingerprint.is_some()
                || crate::engine::catalog::text_revision(registry, backend, model).as_deref()
                    != Some(&clip.revision)
            {
                return Err(BindingError::InvalidVoiceRef);
            }
            Ok(None)
        }
    }
}

pub(super) async fn adopt(
    app: &tauri::AppHandle,
    write: BindingWrite<'_>,
    run_id: String,
    voice: VoiceRef,
    source: Option<BindingAdoptionSource>,
) -> Result<CommandResult, BindingError> {
    let db = app.state::<DatabaseConnection>();
    let voices = app.state::<VoiceState>();
    let _guard = voices.binding_changes.lock().await;
    if let Some(receipt) = write.replay(db.inner()).await? {
        return Ok(receipt);
    }
    let reference = match (&voice, &source) {
        (VoiceRef::Library { id }, Some(_)) => VoiceState::reference(app, id).await,
        _ => None,
    };
    let catalog = catalog::read(app.clone()).await?;
    let project = write.project_id;
    let tx = write.begin(db.inner()).await?;
    if let Some(profile) = super::profile::profiles(&tx, project)
        .await?
        .iter()
        .find(|p| &p.target == write.target)
        && profile.traits.fit(catalog.description(&voice)) == super::age::Fit::Conflict
    {
        return Err(BindingError::InvalidVoiceRef);
    }
    let characters = suggest::current_character_digest(&tx, project).await?;
    let snapshot = suggest::suggestion(&tx, project, Some(&run_id), &characters, &catalog.digest())
        .await?
        .filter(|s| !s.characters_stale)
        .ok_or(BindingError::NotFound)?;
    let entry = suggest::suggested_entry(&snapshot, write.target).ok_or(BindingError::NotFound)?;
    let view = CatalogView::from_snapshot(&catalog);
    view.offered(entry, &voice)?;
    let (clone_route, artifact) = match source {
        Some(source) => {
            let clip = source
                .resolve(&tx, &write, &run_id, &voice, snapshot.suggestion.previews)
                .await?;
            let registry = app
                .state::<EngineState>()
                .registry()
                .map_err(|_| BindingError::ReadFailed)?;
            let route = approved_route(
                &registry,
                project,
                write.target,
                &voice,
                reference.as_ref(),
                &clip,
            )?;
            (route, Some(clip))
        }
        None => (None, None),
    };
    let edit = BindingEdit::Bind {
        voice,
        clone_route: clone_route.map(Box::new),
        origin: BindingOrigin::Suggestion { run_id },
    };
    let application = application(&view, &edit);
    let narrator = matches!(write.target, BindingTarget::Narrator);
    let result = write.apply_locked(&tx, &view, edit).await?;
    if let Some(clip) = &artifact {
        tts_routing::adoption(&tx, clip)
            .await
            .map_err(|_| BindingError::WriteFailed)?;
    }
    tx.commit().await.map_err(|_| BindingError::WriteFailed)?;
    if let Some((id, fingerprint, confirmed)) = application {
        crate::telemetry::cloning::applied(app, &id, fingerprint, narrator, confirmed);
    }
    if artifact.is_some() {
        tts_routing::preferences_changed(app);
    }
    Ok(result)
}

#[cfg(test)]
mod tests;
