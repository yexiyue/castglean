//! Device-ready preset inventory, in model and catalog order.
use super::types::{BindingError, VoiceRef};
use crate::{
    chapter_audio::{self, ChapterAudioDeviceChoice},
    engine::{self, ResourceState},
};

pub(crate) struct ReadyPresets(Vec<PresetModel>);

struct PresetModel {
    backend: String,
    model: String,
    default_voice: String,
    voices: Vec<VoiceRef>,
}

impl ReadyPresets {
    fn ordered(&self, narrator: Option<&VoiceRef>) -> impl Iterator<Item = &PresetModel> {
        let primary = narrator
            .and_then(|voice| match voice {
                VoiceRef::Preset { backend, model, .. } => self
                    .0
                    .iter()
                    .position(|entry| &entry.backend == backend && &entry.model == model),
                VoiceRef::Library { .. } => None,
            })
            .unwrap_or(0);
        self.0.get(primary).into_iter().chain(
            self.0
                .iter()
                .enumerate()
                .filter_map(move |(index, entry)| (index != primary).then_some(entry)),
        )
    }

    pub(super) fn choices(&self, narrator: Option<&VoiceRef>) -> impl Iterator<Item = &VoiceRef> {
        self.ordered(narrator).flat_map(|entry| &entry.voices)
    }

    pub(crate) fn default_narrator(&self) -> Option<&VoiceRef> {
        self.0
            .first()
            .and_then(|entry| {
                entry.voices.iter().find(|voice| {
                matches!(voice, VoiceRef::Preset { voice, .. } if voice == &entry.default_voice)
            })
            })
            .or_else(|| self.choices(None).next())
    }

    pub(super) fn contains(&self, voice: &VoiceRef) -> bool {
        self.choices(None).any(|candidate| candidate == voice)
    }

    #[cfg(test)]
    pub(super) fn from_voices(voices: &[VoiceRef]) -> Self {
        let mut models: Vec<PresetModel> = Vec::new();
        for entry in voices {
            let VoiceRef::Preset { backend, model, .. } = entry else {
                continue;
            };
            if let Some(group) = models
                .iter_mut()
                .find(|group| &group.backend == backend && &group.model == model)
            {
                group.voices.push(entry.clone());
            } else {
                models.push(PresetModel {
                    backend: backend.clone(),
                    model: model.clone(),
                    default_voice: String::new(),
                    voices: vec![entry.clone()],
                });
            }
        }
        Self(models)
    }
}

pub(crate) async fn ready_presets(
    app: &tauri::AppHandle,
    device: Option<ChapterAudioDeviceChoice>,
) -> Result<ReadyPresets, BindingError> {
    let models = engine::commands::list_models(app.clone(), None, None)
        .await
        .map_err(|_| BindingError::ReadFailed)?;
    Ok(ReadyPresets(
        models
            .into_iter()
            .filter(|entry| {
                matches!(entry.resource, ResourceState::Ready)
                    && entry.capabilities.preset
                    && !entry.voice_catalog.is_empty()
                    && chapter_audio::plan::SynthesisDevice::for_model(app, device, entry).is_ok()
            })
            .map(|entry| {
                let mut voices: Vec<_> = entry
                    .voice_catalog
                    .into_iter()
                    .map(|voice| VoiceRef::Preset {
                        backend: entry.backend.clone(),
                        model: entry.model.clone(),
                        voice: voice.id,
                    })
                    .collect();
                voices.sort_by_key(|voice| super::tags::tags(voice).priority.unwrap_or(u16::MAX));
                PresetModel {
                    voices,
                    backend: entry.backend,
                    model: entry.model,
                    default_voice: entry.default_voice,
                }
            })
            .collect(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn voice(model: &str, id: &str) -> VoiceRef {
        VoiceRef::Preset {
            backend: "kokoro".into(),
            model: model.into(),
            voice: id.into(),
        }
    }

    #[test]
    fn default_prefers_supported_engine_voice_and_falls_back_in_catalog_order() {
        let first = voice("main", "first");
        let engine_default = voice("main", "engine");
        let mut bank = ReadyPresets::from_voices(&[first.clone(), engine_default.clone()]);
        assert_eq!(bank.default_narrator(), Some(&first));
        bank.0[0].default_voice = "engine".into();
        assert_eq!(bank.default_narrator(), Some(&engine_default));
    }

    #[test]
    fn prioritizes_the_narrator_model_and_uses_inventory_order_for_library_voices() {
        let a = voice("one", "a");
        let b = voice("two", "b");
        let bank = ReadyPresets::from_voices(&[a.clone(), b.clone()]);
        assert_eq!(bank.choices(Some(&b)).collect::<Vec<_>>(), [&b, &a]);
        assert_eq!(
            bank.choices(Some(&VoiceRef::Library {
                id: "library".into()
            }))
            .collect::<Vec<_>>(),
            [&a, &b]
        );
    }
}
