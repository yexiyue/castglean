//! Verified local references. Catalog and permission formats end at this boundary.
use super::{PersonalCasting, VoiceState, official};
use crate::engine::InferenceDevice;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use talechime::VoiceAsset;
use tauri::Manager;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VoiceGender {
    Female,
    Male,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CloneModel {
    pub backend: String,
    pub model: String,
    pub revision: String,
    pub device: InferenceDevice,
}

enum Access {
    Session,
    Reviewed {
        narrator: bool,
        models: Vec<CloneModel>,
    },
}

pub(crate) struct CastingReference {
    asset: VoiceAsset,
    pub analysis: Option<super::analysis::VoiceAnalysis>,
    pub gender: Option<VoiceGender>,
    access: Access,
}

impl CastingReference {
    pub(super) fn reviewed(
        asset: VoiceAsset,
        analysis: Option<super::analysis::VoiceAnalysis>,
        gender: Option<VoiceGender>,
        narrator: bool,
        models: Vec<CloneModel>,
    ) -> Option<Self> {
        if models.is_empty() {
            return None;
        }
        Some(Self {
            analysis,
            asset,
            gender,
            access: Access::Reviewed { narrator, models },
        })
    }

    pub(crate) fn id(&self) -> &str {
        self.asset.id()
    }
    pub(crate) fn fingerprint(&self) -> &str {
        self.asset.fingerprint()
    }
    pub(crate) fn description(&self) -> Option<&str> {
        match self.access {
            Access::Reviewed { .. } => official::description(&self.asset),
            Access::Session => self.asset.description(),
        }
    }
    pub(crate) fn casting_description(&self) -> Option<String> {
        self.analysis
            .map(|a| a.hint(self.gender, self.description()))
            .or_else(|| self.description().map(str::to_owned))
    }
    pub(crate) fn narrator(&self) -> Option<bool> {
        match self.access {
            Access::Session => None,
            Access::Reviewed { narrator, .. } => Some(narrator),
        }
    }
    pub(crate) fn permits(&self, model: &CloneModel) -> bool {
        supports_reference(&model.backend, &model.model, &self.asset)
            && match &self.access {
                Access::Session => true,
                Access::Reviewed { models, .. } => models.contains(model),
            }
    }
}

pub(crate) fn supports_reference(backend: &str, model: &str, asset: &VoiceAsset) -> bool {
    !asset.transcript().trim().is_empty()
        && supports_duration(backend, model, asset.duration_seconds())
}

// Mirrors TaleChime's reference loaders. Realtime has a shorter window than Nano.
pub(crate) fn supports_duration(backend: &str, model: &str, seconds: f64) -> bool {
    let max = match (backend, model) {
        ("moss", "realtime-1.7b") => 10.,
        ("qwen" | "indextts", _) => 15.,
        ("moss" | "voxcpm" | "omnivoice" | "cosyvoice3", _) => 30.,
        _ => return seconds.is_finite() && seconds > 0.,
    };
    (1.0..=max).contains(&seconds)
}

/// Reserve every published recording, including those without a usable
/// route or an intact receipt. A personal grant cannot widen its matrix.
#[derive(Default)]
pub(super) struct ReviewedReferences {
    pub fingerprints: HashSet<String>,
    pub installed: Vec<CastingReference>,
}

impl VoiceState {
    pub(super) fn casting_candidates(&self, reviewed: ReviewedReferences) -> Vec<CastingReference> {
        let _guard = super::lock_catalog();
        // Match the inventory/permission lock order, then release permissions before I/O.
        let Ok(grants) = self.permissions.lock().map(|g| g.clone()) else {
            return Vec::new();
        };
        let personal = grants.into_iter().filter_map(|(id, (fingerprint, mode))| {
            if mode == PersonalCasting::Off || reviewed.fingerprints.contains(&fingerprint) {
                return None;
            }
            let asset = self.library.get(&id).ok()?;
            (asset.fingerprint() == fingerprint).then(|| CastingReference {
                analysis: self.analysis.get(asset.fingerprint()),
                asset,
                gender: mode.gender(),
                access: Access::Session,
            })
        });
        personal
            .chain(reviewed.installed)
            .map(|r| (r.id().to_owned(), r))
            .collect::<BTreeMap<_, _>>()
            .into_values()
            .collect()
    }
}

/// AI hints and automatic allocation use the same verified local identities.
pub(crate) async fn casting_references(app: &tauri::AppHandle) -> Vec<CastingReference> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<VoiceState>();
        official::installed_references(&app, &state)
            .map(|reviewed| state.casting_candidates(reviewed))
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}
