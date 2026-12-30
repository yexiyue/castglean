//! Reference transcription uses a single lazy CPU session, separate from chapter readback.
use super::{EngineState, ModelEntry, inventory};
pub(crate) use crate::app_state::speech::TranscriptionPreference as Model;
use std::{io::Cursor, path::Path};
use talechime::{PinnedManifest, QwenTranscriber, SenseVoiceTranscriber};

pub(super) const BACKEND: &str = "asr";
const TARGET_SAMPLE_RATE: u32 = 16_000;
use talechime::transcription::Transcript as AsrTranscript;
pub(crate) type Recognition = (Model, AsrTranscript);

impl Model {
    fn other(self) -> Self {
        match self {
            Self::Qwen => Self::SenseVoice,
            Self::SenseVoice => Self::Qwen,
        }
    }

    pub(super) fn id(self) -> &'static str {
        match self {
            Self::Qwen => "qwen3-asr-0.6b",
            Self::SenseVoice => "sensevoice-small-int8",
        }
    }

    pub(super) fn resolve(backend: &str, id: &str) -> Option<Self> {
        [Self::Qwen, Self::SenseVoice]
            .into_iter()
            .find(|model| backend == BACKEND && model.id() == id)
    }

    pub(super) fn manifest(self) -> PinnedManifest {
        match self {
            Self::Qwen => QwenTranscriber::manifest(),
            Self::SenseVoice => SenseVoiceTranscriber::manifest(),
        }
    }

    pub(super) async fn entry(self, state: &EngineState) -> anyhow::Result<ModelEntry> {
        let cache = state.download_config()?.cache_dir;
        let scan = self.manifest().inspect(&cache).await;
        let (name, spec) = match self {
            Self::Qwen => ("Qwen3-ASR", "0.6B"),
            Self::SenseVoice => ("SenseVoiceSmall", "INT8"),
        };
        Ok(ModelEntry::cpu_analysis(
            super::ModelPurpose::Asr,
            BACKEND,
            self.id(),
            name,
            Some(spec.into()),
            inventory::from_scan(scan.map(|scan| scan.status)),
        ))
    }

    pub(super) async fn verify(self, cache: &Path) -> anyhow::Result<()> {
        let cache = cache.to_owned();
        tokio::task::spawn_blocking(move || match self {
            Self::Qwen => QwenTranscriber::load(&cache).map(drop),
            Self::SenseVoice => SenseVoiceTranscriber::load(&cache).map(drop),
        })
        .await?
    }
}

/// Nano and CUDA chapter readback require Qwen regardless of reference preferences.
pub(crate) fn available(cache: &Path) -> bool {
    QwenTranscriber::manifest().present(cache)
}

pub(crate) fn reference_model(cache: &Path, preference: Model) -> Option<Model> {
    select(preference, |model| model.manifest().present(cache))
}

fn select(preference: Model, ready: impl Fn(Model) -> bool) -> Option<Model> {
    [preference, preference.other()]
        .into_iter()
        .find(|&model| ready(model))
}

// Presence only checks file sizes. Let the SDK verify on lazy load and try the
// other local recognizer once on failure, without hashing either snapshot twice.
fn with_fallback(
    model: Model,
    present: impl FnOnce(Model) -> bool,
    mut recognize: impl FnMut(Model) -> anyhow::Result<AsrTranscript>,
) -> anyhow::Result<Recognition> {
    let mut run = |candidate| recognize(candidate).map(|text| (candidate, text));
    run(model).or_else(|error| {
        let other = model.other();
        if present(other) {
            run(other)
        } else {
            Err(error)
        }
    })
}

#[derive(Default)]
pub(super) struct Session(Option<Recognizer>);

enum Recognizer {
    Qwen(Box<QwenTranscriber>),
    SenseVoice(Box<SenseVoiceTranscriber>),
}

impl Recognizer {
    fn model(&self) -> Model {
        match self {
            Self::Qwen(_) => Model::Qwen,
            Self::SenseVoice(_) => Model::SenseVoice,
        }
    }
}

impl Session {
    pub(super) fn transcribe(
        &mut self,
        model: Model,
        cache: &Path,
        wav: &[u8],
    ) -> anyhow::Result<Recognition> {
        let samples = wav_to_mono_16k(wav)?;
        anyhow::ensure!(
            samples.iter().all(|s| s.is_finite()),
            "non-finite ASR samples"
        );
        with_fallback(
            model,
            |other| other.manifest().present(cache),
            |candidate| self.recognize(candidate, cache, &samples),
        )
    }

    fn recognize(
        &mut self,
        model: Model,
        cache: &Path,
        samples: &[f32],
    ) -> anyhow::Result<AsrTranscript> {
        // Drop the previous weights before loading the next recognizer.
        drop(self.0.take_if(|current| current.model() != model));
        let session = self.0.get_or_insert_with(|| match model {
            Model::Qwen => Recognizer::Qwen(Box::default()),
            Model::SenseVoice => Recognizer::SenseVoice(Box::default()),
        });
        match session {
            Recognizer::Qwen(engine) => engine.transcribe(cache, samples),
            Recognizer::SenseVoice(engine) => engine.transcribe(cache, samples),
        }
    }
}

/// `model` is the recognizer that returned a result. No model is credited on failure.
pub(crate) fn result_fields(requested: Model, result: Option<&Recognition>) -> serde_json::Value {
    let code = |model| match model {
        Model::SenseVoice => "sensevoice",
        Model::Qwen => "qwen3_asr",
    };
    let outcome = match result {
        None => "failed",
        Some((_, text)) if text.text.trim().is_empty() => "empty",
        Some(_) => "success",
    };
    serde_json::json!({
        "requested_model": code(requested),
        "model": result.map(|(actual, _)| code(*actual)),
        "outcome": outcome,
        "mismatch": "unknown",
        "clone_schema": 1,
    })
}

/// Decode a WAV payload to mono 16 kHz `f32` samples.
fn wav_to_mono_16k(wav: &[u8]) -> anyhow::Result<Vec<f32>> {
    let mut reader = hound::WavReader::new(Cursor::new(wav))?;
    let spec = reader.spec();
    anyhow::ensure!(
        spec.sample_rate > 0 && spec.channels > 0,
        "invalid WAV audio header"
    );
    let interleaved: Vec<f32> = match spec.sample_format {
        hound::SampleFormat::Float => reader.samples::<f32>().collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let bits = spec.bits_per_sample;
            anyhow::ensure!(
                (1..=32).contains(&bits),
                "unsupported WAV bit depth: {bits}"
            );
            let scale = (1_u64 << (bits - 1)) as f32;
            reader
                .samples::<i32>()
                .map(|sample| sample.map(|value| (value as f32 / scale).clamp(-1.0, 1.0)))
                .collect::<Result<_, _>>()?
        }
    };
    let channels = spec.channels as usize;
    anyhow::ensure!(
        !interleaved.is_empty() && interleaved.len().is_multiple_of(channels),
        "empty or truncated WAV payload"
    );
    let mono: Vec<f32> = if channels == 1 {
        interleaved
    } else {
        interleaved
            .chunks_exact(channels)
            .map(|frame| frame.iter().sum::<f32>() / channels as f32)
            .collect()
    };
    talechime::speaker::resample_mono(mono, spec.sample_rate, TARGET_SAMPLE_RATE)
}

#[cfg(test)]
mod tests;
