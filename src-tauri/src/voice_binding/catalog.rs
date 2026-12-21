//! Read-time voice reference resolution against the current catalog.
//! Validity is computed, never stored: catalog changes surface without writes.
use super::types::{
    BindingError, CatalogSnapshot, CatalogVoice, PresetCatalogEntry, SuggestedVoice,
    TargetSuggestion, VoiceRef,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use tauri::Manager;

/// Lazily reads the current voice catalog for casting acceptance.
pub(crate) type CatalogProvider =
    std::sync::Arc<dyn Fn() -> Result<CatalogSnapshot, BindingError> + Send + Sync>;

/// Why a binding or suggestion entry does not resolve right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VoiceValidity {
    Valid,
    LibraryMissing,
    PresetMissing,
}

/// The resolving side of the catalog: library asset ids and preset tuples that
/// the current library and engine build actually provide.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct CatalogView {
    library: BTreeMap<String, Option<String>>,
    presets: BTreeMap<String, BTreeMap<String, BTreeSet<String>>>,
}

impl CatalogView {
    pub(crate) fn from_parts(
        library_ids: impl IntoIterator<Item = String>,
        presets: impl IntoIterator<Item = (String, String, String)>,
    ) -> Self {
        let mut catalog = Self {
            library: library_ids.into_iter().map(|id| (id, None)).collect(),
            presets: BTreeMap::new(),
        };
        for (backend, model, voice) in presets {
            catalog
                .presets
                .entry(backend)
                .or_default()
                .entry(model)
                .or_default()
                .insert(voice);
        }
        catalog
    }

    /// A frozen casting snapshot resolves the same way the live catalog does.
    pub(crate) fn from_snapshot(snapshot: &CatalogSnapshot) -> Self {
        let mut view = Self::from_parts(
            [],
            snapshot
                .presets
                .iter()
                .map(|p| (p.backend.clone(), p.model.clone(), p.voice.clone())),
        );
        view.library = snapshot
            .library
            .iter()
            .map(|v| (v.id.clone(), v.fingerprint.clone()))
            .collect();
        view
    }

    pub(super) fn fingerprint(&self, voice: &VoiceRef) -> Option<&str> {
        let VoiceRef::Library { id } = voice else {
            return None;
        };
        self.library.get(id)?.as_deref()
    }

    /// Presets resolve by tuple. A library suggestion must still have the
    /// recording frozen with it, even if an unrelated catalog entry changed.
    pub(super) fn evaluate_frozen(
        &self,
        voice: &VoiceRef,
        fingerprint: Option<&str>,
    ) -> VoiceValidity {
        if self.fingerprint(voice) != fingerprint {
            return VoiceValidity::LibraryMissing;
        }
        self.evaluate(voice)
    }

    pub(super) fn offered<'a>(
        &self,
        entry: &'a TargetSuggestion,
        voice: &VoiceRef,
    ) -> Result<&'a SuggestedVoice, BindingError> {
        let candidate = entry
            .voice_candidates
            .iter()
            .find(|c| &c.voice == voice)
            .ok_or(BindingError::InvalidData)?;
        if self.evaluate_frozen(voice, candidate.fingerprint.as_deref()) != VoiceValidity::Valid {
            return Err(BindingError::InvalidVoiceRef);
        }
        Ok(candidate)
    }

    pub(crate) fn evaluate(&self, voice: &VoiceRef) -> VoiceValidity {
        match voice {
            VoiceRef::Library { id } => {
                if self.library.contains_key(id) {
                    VoiceValidity::Valid
                } else {
                    VoiceValidity::LibraryMissing
                }
            }
            VoiceRef::Preset {
                backend,
                model,
                voice,
            } => {
                if self
                    .presets
                    .get(backend)
                    .and_then(|models| models.get(model))
                    .is_some_and(|voices| voices.contains(voice))
                {
                    VoiceValidity::Valid
                } else {
                    VoiceValidity::PresetMissing
                }
            }
        }
    }
}

/// Async IPC reads keep filesystem inventory work off the host runtime.
pub(crate) async fn read(app: tauri::AppHandle) -> Result<CatalogSnapshot, BindingError> {
    tauri::async_runtime::spawn_blocking(move || snapshot(&app))
        .await
        .map_err(|_| BindingError::ReadFailed)?
}

impl CatalogSnapshot {
    /// Freeze the existing reading order with a new AI casting request. All
    /// catalog entries stay addressable for explicit requests and approvals.
    pub(crate) async fn for_casting(mut self, app: &tauri::AppHandle) -> Self {
        use crate::{
            engine,
            tts_routing::{self, Language, policy::PresetUse},
        };
        if app.try_state::<engine::EngineState>().is_none() {
            return self;
        };
        let Ok(models) = engine::commands::casting_models(app).await else {
            return self;
        };
        // This catalog has no chapter. Rank suggestions for the Chinese role
        // library without granting unknown-language chapters automatic access.
        if !self.library.is_empty() {
            let references = crate::voices::casting_references(app).await;
            self.describe_library(references.iter().map(|r| (r.id(), r.gender, r.narrator())));
            let hints: BTreeMap<_, _> = references
                .iter()
                .filter(|r| r.analysis.is_some())
                .map(|r| ((r.id(), r.fingerprint()), r))
                .collect();
            for voice in &mut self.library {
                if let Some(fp) = voice.fingerprint.as_deref()
                    && let Some(r) = hints.get(&(voice.id.as_str(), fp))
                {
                    voice.recording_hint = r.analysis.map(|a| a.hint(r.gender, None));
                }
            }
        }
        let mut ready = super::load_presets(
            app,
            &models,
            None,
            "",
            Language::Chinese,
            PresetUse::Suggest,
        )
        .await;
        ready.set_priority(&tts_routing::model_priority(app));
        self.prioritize(&ready.narrator_order().1);
        for preset in &mut self.presets {
            preset.ready = Some(models.iter().any(|m| {
                m.backend == preset.backend
                    && m.model == preset.model
                    && m.resource == engine::ResourceState::Ready
                    && !m.available_devices.is_empty()
                    && m.capabilities.preset
            }));
        }
        self
    }

    // Only enrich the frozen AI input. Manual labels and reference identity stay unchanged.
    pub(super) fn describe_library<'a>(
        &mut self,
        references: impl Iterator<Item = (&'a str, Option<super::VoiceGender>, Option<bool>)>,
    ) {
        let hints: BTreeMap<_, _> = references
            .map(|(id, gender, narrator)| (id, (gender, narrator)))
            .collect();
        for voice in &mut self.library {
            if let Some(&(gender, narrator)) = hints.get(voice.id.as_str()) {
                voice.gender = gender;
                voice.narrator = narrator;
            }
        }
    }

    pub(super) fn describe_presets(&mut self, backend: &str, model: &str, revision: &str) {
        for preset in &mut self.presets {
            if preset.backend == backend && preset.model == model {
                preset.description =
                    super::tags::preset_description(backend, model, revision, &preset.voice)
                        .map(str::to_owned);
            }
        }
    }

    fn prioritize(&mut self, rows: &[super::ReadyModel<'_>]) {
        self.presets.sort_by_cached_key(|preset| {
            rows.iter()
                .find(|row| row.backend == preset.backend && row.model == preset.model)
                .and_then(|row| row.tried)
                .unwrap_or(usize::MAX)
        });
    }
}

/// Full catalog snapshot with labels and descriptions, frozen for casting runs.
pub(crate) fn snapshot(app: &tauri::AppHandle) -> Result<CatalogSnapshot, BindingError> {
    let voices = app
        .state::<crate::voices::VoiceState>()
        .catalog_voices()
        .map_err(|_| BindingError::ReadFailed)?;
    let engine_state = app.state::<crate::engine::EngineState>();
    // Freeze the same revision-specific preset labels for suggestion, audition
    // and adoption reads. Runtime ordering and acoustic hints stay out of identity.
    let registry = engine_state
        .registry()
        .map_err(|_| BindingError::ReadFailed)?;
    let models = registry.catalog().map_err(|_| BindingError::ReadFailed)?;
    let mut catalog = CatalogSnapshot {
        library: voices
            .into_iter()
            .map(|voice| CatalogVoice {
                recording_hint: None,
                fingerprint: Some(voice.fingerprint().to_owned()),
                gender: None,
                narrator: None,
                id: voice.id().to_owned(),
                name: voice.name().to_owned(),
                description: voice.description().map(str::to_owned),
            })
            .collect(),
        presets: models
            .into_iter()
            .flat_map(|entry| {
                let presets = crate::engine::catalog::preset_catalog(&entry);
                let model = entry.model.unwrap_or_default();
                presets.into_iter().map(move |preset| PresetCatalogEntry {
                    ready: None,
                    description: None,
                    backend: entry.backend.clone(),
                    model: model.clone(),
                    name: preset.name,
                    voice: preset.id,
                })
            })
            .collect(),
    };
    let keys: BTreeSet<_> = catalog
        .presets
        .iter()
        .map(|row| (row.backend.clone(), row.model.clone()))
        .collect();
    for (backend, model) in keys {
        if let Some(revision) = crate::engine::catalog::text_revision(&registry, &backend, &model) {
            catalog.describe_presets(&backend, &model, &revision);
        }
    }
    Ok(catalog)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view() -> CatalogView {
        CatalogView::from_parts(
            ["voice-a".to_owned(), "voice-b".to_owned()],
            [
                ("cpu".to_owned(), "kokoro".to_owned(), "zf_1".to_owned()),
                ("metal".to_owned(), "qwen".to_owned(), "v2".to_owned()),
            ],
        )
    }

    #[test]
    fn resolves_library_and_preset_references() {
        let view = view();
        assert_eq!(
            view.evaluate(&VoiceRef::Library {
                id: "voice-a".into()
            }),
            VoiceValidity::Valid
        );
        assert_eq!(
            view.evaluate(&VoiceRef::Library {
                id: "voice-gone".into()
            }),
            VoiceValidity::LibraryMissing
        );
        assert_eq!(
            view.evaluate(&VoiceRef::Preset {
                backend: "cpu".into(),
                model: "kokoro".into(),
                voice: "zf_1".into()
            }),
            VoiceValidity::Valid
        );
        for (backend, model, voice) in [
            ("cpu", "kokoro", "zf_2"),
            ("cpu", "removed", "zf_1"),
            ("gpu", "kokoro", "zf_1"),
        ] {
            assert_eq!(
                view.evaluate(&VoiceRef::Preset {
                    backend: backend.into(),
                    model: model.into(),
                    voice: voice.into()
                }),
                VoiceValidity::PresetMissing
            );
        }
    }

    #[test]
    fn preset_resolution_preserves_tuple_boundaries() {
        let catalog = CatalogView::from_parts([], [("cpu/a".into(), "b".into(), "one".into())]);
        assert_eq!(
            catalog.evaluate(&VoiceRef::Preset {
                backend: "cpu".into(),
                model: "a/b".into(),
                voice: "one".into(),
            }),
            VoiceValidity::PresetMissing
        );
    }

    #[test]
    fn library_hints_are_optional_and_do_not_change_identity() {
        use crate::voice_binding::VoiceGender::{Female, Male};
        let mut catalog: CatalogSnapshot = serde_json::from_value(serde_json::json!({
            "library": [{"id":"installed","name":"甲"},{"id":"allowed","name":"乙"},{"id":"other","name":"男声"}],
            "presets": []
        })).unwrap();
        let before = catalog.digest();
        catalog.describe_library(
            [
                ("installed", Some(Male), Some(true)),
                ("allowed", Some(Female), None),
            ]
            .into_iter(),
        );
        assert_eq!(catalog.library[0].gender, Some(Male));
        assert_eq!(catalog.library[0].narrator, Some(true));
        assert_eq!(catalog.library[1].gender, Some(Female));
        assert_eq!(catalog.library[2].gender, None);
        catalog.library[0].recording_hint = Some("高音".into());
        assert_eq!(catalog.digest(), before);
        let copy =
            serde_json::from_value::<CatalogSnapshot>(serde_json::to_value(&catalog).unwrap())
                .unwrap();
        assert_eq!(copy, catalog);
    }

    #[test]
    fn qwen_age_guidance_invalidates_the_frozen_catalog() {
        let mut catalog = CatalogSnapshot {
            library: vec![],
            presets: vec![PresetCatalogEntry {
                ready: None,
                backend: "qwen".into(),
                model: super::super::tags::QWEN_MODEL.into(),
                voice: "serena".into(),
                name: "Serena".into(),
                description: None,
            }],
        };
        let digest = catalog.digest();
        catalog.describe_presets(
            "qwen",
            super::super::QWEN_MODEL,
            super::super::QWEN_REVISION,
        );
        assert_ne!(catalog.digest(), digest);
        assert_eq!(catalog.presets[0].name, "Serena");
        let json = serde_json::to_value(&catalog).unwrap();
        assert_eq!(
            json["presets"][0]["description"],
            "普通话，青年女声，温暖轻柔"
        );
    }

    #[test]
    fn casting_uses_ready_order_without_changing_identity_or_voice_order() {
        let preset = |backend: &str, id: &str| PresetCatalogEntry {
            ready: None,
            description: None,
            backend: backend.into(),
            model: "model".into(),
            voice: id.into(),
            name: id.into(),
        };
        let row = |backend, tried| crate::voice_binding::ReadyModel {
            backend,
            model: "model",
            tried,
            verified: tried.is_some(),
            device: crate::engine::InferenceDevice::Metal,
            speed: None,
        };
        let mut catalog = CatalogSnapshot {
            library: vec![],
            presets: vec![
                preset("offline", "x"),
                preset("compact", "a"),
                preset("voxcpm", "b"),
                preset("voxcpm", "c"),
            ],
        };
        let digest = catalog.digest();
        catalog.prioritize(&[
            row("offline", None),
            row("compact", Some(1)),
            row("voxcpm", Some(0)),
        ]);
        assert_eq!(
            catalog
                .presets
                .iter()
                .map(|p| p.voice.as_str())
                .collect::<Vec<_>>(),
            ["b", "c", "a", "x"]
        );
        assert_eq!(catalog.digest(), digest);
        catalog.prioritize(&[row("voxcpm", Some(1)), row("compact", Some(0))]);
        assert_eq!(catalog.presets[0].voice, "a");
        assert_eq!(catalog.digest(), digest);
    }

    #[test]
    fn snapshot_and_live_parts_agree() {
        let snapshot = CatalogSnapshot {
            library: vec![super::super::types::CatalogVoice {
                recording_hint: None,
                fingerprint: None,
                gender: None,
                narrator: None,
                id: "voice-a".into(),
                name: "A".into(),
                description: None,
            }],
            presets: vec![super::super::types::PresetCatalogEntry {
                ready: None,
                description: None,
                backend: "cpu".into(),
                model: "kokoro".into(),
                voice: "zf_1".into(),
                name: "一号".into(),
            }],
        };
        let from_snapshot = CatalogView::from_snapshot(&snapshot);
        let from_parts = CatalogView::from_parts(
            ["voice-a".to_owned()],
            [("cpu".to_owned(), "kokoro".to_owned(), "zf_1".to_owned())],
        );
        assert_eq!(from_snapshot, from_parts);
    }
}
