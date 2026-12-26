//! Host WAV adapter for TaleChime's offline single-model transcription session.
use super::{EngineState, InferenceDevice, ModelCapabilities, ModelEntry, inventory};
use std::{io::Cursor, path::Path};
use talechime::{PinnedScan, QwenTranscriber};

pub(crate) const BACKEND: &str = "asr";
pub(crate) const MODEL: &str = "qwen3-asr-0.6b";
const NAME: &str = "Qwen3-ASR";

const TARGET_SAMPLE_RATE: u32 = 16_000;
pub(crate) use talechime::transcription::Transcript as AsrTranscript;

pub(crate) fn matches(backend: &str, model: &str) -> bool {
    backend == BACKEND && model == MODEL
}

pub(super) async fn entry(state: &EngineState) -> anyhow::Result<ModelEntry> {
    let cache = state.download_config()?.cache_dir;
    let resource = inventory::from_scan(inspect(&cache).await.map(|scan| scan.status));
    Ok(ModelEntry {
        purpose: super::ModelPurpose::Asr,
        technical_spec: Some("0.6B".into()),
        design: None,
        backend: BACKEND.into(),
        model: MODEL.into(),
        name: NAME.into(),
        compiled_devices: vec![InferenceDevice::Cpu],
        available_devices: vec![InferenceDevice::Cpu],
        voice_catalog: vec![],
        default_voice: String::new(),
        capabilities: ModelCapabilities {
            preset: false,
            reference_cloning: false,
            narration_style: false,
            style: false,
        },
        style_spec: None,
        voices: 0,
        resource,
        unavailable_reason: None,
    })
}

pub(super) async fn inspect(cache: &Path) -> anyhow::Result<PinnedScan> {
    QwenTranscriber::manifest().inspect(cache).await
}

pub(crate) fn available(cache: &Path) -> bool {
    QwenTranscriber::manifest().present(cache)
}

pub(super) async fn verify(cache: &Path) -> anyhow::Result<()> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || QwenTranscriber::load(&cache).map(drop)).await?
}

#[derive(Default)]
pub(super) struct Session(QwenTranscriber);

impl Session {
    pub(super) fn transcribe(&mut self, cache: &Path, wav: &[u8]) -> anyhow::Result<AsrTranscript> {
        self.0.transcribe(cache, &wav_to_mono_16k(wav)?)
    }
}

/// Decode a WAV payload to mono 16 kHz `f32` samples suitable for Qwen3-ASR.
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
mod tests {
    use super::*;
    use crate::engine::{
        ResourceKey,
        preparation::{self, Target},
    };

    fn host(root: &Path) -> EngineState {
        EngineState::new(
            root.join("settings.json"),
            root.join("hub"),
            root.join("data"),
            root.join("app-cache"),
        )
    }

    fn synth_wav(sample_rate: u32, channels: u16, frames: usize, amplitude: i16) -> Vec<u8> {
        let spec = hound::WavSpec {
            channels,
            sample_rate,
            bits_per_sample: 16,
            sample_format: hound::SampleFormat::Int,
        };
        let mut bytes = Vec::new();
        let mut writer = hound::WavWriter::new(Cursor::new(&mut bytes), spec).unwrap();
        for _ in 0..frames {
            for _ in 0..channels {
                writer.write_sample(amplitude).unwrap();
            }
        }
        writer.finalize().unwrap();
        bytes
    }

    #[tokio::test]
    async fn asr_model_inventory_reports_missing_and_detects_corruption() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let state = host(root.path());
        let registry = state.registry()?;
        assert!(Target::resolve(&registry, BACKEND, Some("unknown")).is_err());
        assert!(Target::resolve(&registry, BACKEND, Some(MODEL)).is_ok());

        let key = ResourceKey::model(BACKEND, MODEL);
        assert!(key.valid());

        let manifest = QwenTranscriber::manifest();
        let total_size: u64 = manifest.files.iter().map(|file| file.size).sum();
        let plan = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        assert_eq!(plan.download_bytes, total_size as f64);
        assert!(!available(&state.default_cache_dir));

        let snap = state
            .default_cache_dir
            .join(format!("models--{}", manifest.repo.replace('/', "--")))
            .join("snapshots")
            .join(manifest.revision);
        std::fs::create_dir_all(&snap)?;
        std::fs::write(snap.join("config.json"), b"corrupted")?;
        let scan = inspect(&state.default_cache_dir).await?;
        assert!(matches!(
            scan.status,
            talechime::ResourceStatus::Missing { missing_bytes } if missing_bytes == total_size
        ));
        assert!(verify(&state.default_cache_dir).await.is_err());
        Ok(())
    }

    #[test]
    fn wav_conversion_mixes_stereo_and_resamples_to_16khz() -> anyhow::Result<()> {
        let wav = synth_wav(24_000, 2, 24_000, 16384);
        let samples = wav_to_mono_16k(&wav)?;
        assert!(
            (15_000..=17_000).contains(&samples.len()),
            "unexpected resampled length: {}",
            samples.len()
        );
        assert!(samples.iter().all(|s| s.is_finite()));
        Ok(())
    }

    #[test]
    fn silence_returns_empty_transcript_without_loading_model() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let wav = synth_wav(16_000, 1, 1600, 0);
        let transcript = Session::default().transcribe(root.path(), &wav)?;
        assert_eq!(transcript.text, "");
        assert_eq!(transcript.language, "");
        Ok(())
    }
}
