//! Local CPU speech recognition (Qwen3-ASR 0.6B) sharing the host Hub cache.
use super::{
    EngineState, InferenceDevice, ModelCapabilities, ModelEntry, emotion::checked_path, inventory,
};
use castglean_emotion::ModelFile;
use std::{
    io::Cursor,
    path::{Path, PathBuf},
};
use talechime::{Downloads, Event, FileProgressBridge, ResourceInventory, ResourceStatus};
use talechime_backends::downloads::HubResource;
use talechime_qwen3_asr::{AsrInference, TranscribeOptions};
use talechime_qwen3_tts::audio::{AudioBuffer, resample};
use tokio::sync::mpsc;

pub(crate) const BACKEND: &str = "asr";
pub(crate) const MODEL: &str = "qwen3-asr-0.6b";
const NAME: &str = "Qwen3-ASR 0.6B";
const REPO: &str = "Qwen/Qwen3-ASR-0.6B-hf";
const REVISION: &str = "7f1569a48a89f3e3f4dc3a5c9d28bddd903bc76c";

const TARGET_SAMPLE_RATE: u32 = 16_000;
const MIN_SEGMENT_SAMPLES: usize = 400;
const MAX_SEGMENT_SAMPLES: usize = 480_000;
const SILENCE_THRESHOLD: f32 = 1e-7;

/// Pinned snapshot files matching TaleChime's `asr/qwen06.json` manifest so both
/// apps share the exact same Hugging Face Hub cache entries.
const FILES: [ModelFile; 4] = [
    ModelFile {
        name: "model.safetensors",
        size: 1_564_928_088,
        sha256: "d3f212dd20abecd315d830bc54ae3865e56ebfc3276484e57b771288ba27fd35",
    },
    ModelFile {
        name: "config.json",
        size: 2_398,
        sha256: "9eecf6f1b383e343889c2e6010e632590fa57d4bc678e151c7d6a160a0dfb04a",
    },
    ModelFile {
        name: "tokenizer.json",
        size: 11_429_653,
        sha256: "fe1fad59be22a41ee293363fcf95fdedbc7c93f3b49270b1d2e18bd1399a7a05",
    },
    ModelFile {
        name: "README.md",
        size: 16_538,
        sha256: "742006d0f99ce6475b1c5e7b66e4a2f166cce836dd7ce3d7f20707252859195a",
    },
];

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct AsrTranscript {
    pub text: String,
    pub language: String,
}

pub(crate) fn matches(backend: &str, model: &str) -> bool {
    backend == BACKEND && model == MODEL
}

pub(super) async fn entry(state: &EngineState) -> anyhow::Result<ModelEntry> {
    let cache = state.download_config()?.cache_dir;
    let resource = inventory::from_scan(inspect(&cache).await.map(|scan| scan.status));
    Ok(ModelEntry {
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

fn repo_folder() -> String {
    format!("models--{}", REPO.replace('/', "--"))
}

fn snapshot(cache: &Path) -> PathBuf {
    cache.join(repo_folder()).join("snapshots").join(REVISION)
}

fn cached(cache: &Path, name: &str) -> anyhow::Result<Option<PathBuf>> {
    checked_path(cache, &snapshot(cache).join(name))
}

fn check_destinations(cache: &Path) -> anyhow::Result<()> {
    let repo = repo_folder();
    checked_path(cache, &cache.join(&repo).join("blobs"))?;
    checked_path(cache, &cache.join(".locks").join(&repo))?;
    checked_path(cache, &snapshot(cache))?;
    Ok(())
}

pub(super) struct Scan {
    pub status: ResourceStatus,
    pub inventory: ResourceInventory,
    pub missing: Vec<ModelFile>,
}

pub(super) async fn inspect(cache: &Path) -> anyhow::Result<Scan> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut missing = Vec::new();
        let mut missing_bytes = 0;
        let mut fingerprint = format!("{REPO}@{REVISION}");
        for file in FILES {
            let valid = match cached(&cache, file.name)? {
                Some(path) => file.verified(&path)?,
                None => false,
            };
            if !valid {
                missing.push(file);
                missing_bytes += file.size;
            }
            fingerprint.push_str(&format!(
                "/{}:{}:{}:{valid}",
                file.name, file.size, file.sha256
            ));
        }
        if !missing.is_empty() {
            check_destinations(&cache)?;
        }
        let ready = FILES.len() - missing.len();
        let status = match ready {
            0 => ResourceStatus::Missing { missing_bytes },
            n if n == FILES.len() => ResourceStatus::Ready,
            _ => ResourceStatus::Partial {
                ready,
                total: FILES.len(),
                missing_bytes,
            },
        };
        Ok(Scan {
            status,
            inventory: ResourceInventory {
                missing_bytes,
                fingerprint,
            },
            missing,
        })
    })
    .await?
}

pub(super) async fn prepare(
    downloads: &Downloads,
    missing: &[ModelFile],
    tx: mpsc::Sender<Event>,
) -> anyhow::Result<()> {
    for file in missing {
        check_destinations(downloads.cache_dir())?;
        let resource = HubResource {
            repo: REPO,
            revision: REVISION,
            filename: file.name,
            size: file.size,
            sha256: file.sha256,
        };
        let progress = FileProgressBridge::new(tx.clone(), file.name.to_owned(), file.size);
        downloads.ensure_resource(resource, progress).await?;
    }
    Ok(())
}

/// Metadata-only availability check; loading verifies the actual model files.
pub(crate) fn available(cache: &Path) -> bool {
    FILES.into_iter().all(|file| {
        let Ok(Some(path)) = cached(cache, file.name) else {
            return false;
        };
        path.metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() == file.size)
    })
}

fn resolve_required_file(cache: &Path, name: &str) -> anyhow::Result<PathBuf> {
    let file = FILES
        .into_iter()
        .find(|entry| entry.name == name)
        .ok_or_else(|| anyhow::anyhow!("unknown ASR file {name}"))?;
    let path = cached(cache, name)?.ok_or_else(|| anyhow::anyhow!("missing {name}"))?;
    anyhow::ensure!(file.verified(&path)?, "invalid ASR file {name}");
    Ok(path)
}

fn load_inference(cache: &Path) -> anyhow::Result<AsrInference> {
    let config = resolve_required_file(cache, "config.json")?;
    let tokenizer = resolve_required_file(cache, "tokenizer.json")?;
    let weights = resolve_required_file(cache, "model.safetensors")?;
    AsrInference::load_files(&config, &tokenizer, &weights, candle_core::Device::Cpu)
        .map_err(Into::into)
}

pub(super) async fn verify(cache: &Path) -> anyhow::Result<()> {
    let cache = cache.to_owned();
    tokio::task::spawn_blocking(move || load_inference(&cache).map(drop)).await?
}

/// Decode a WAV payload to mono 16 kHz `f32` samples suitable for Qwen3-ASR.
pub(crate) fn wav_to_mono_16k(wav: &[u8]) -> anyhow::Result<Vec<f32>> {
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
    if spec.sample_rate == TARGET_SAMPLE_RATE {
        return Ok(mono);
    }
    let resampled = resample(
        &AudioBuffer::new(mono, spec.sample_rate),
        TARGET_SAMPLE_RATE,
    )?;
    Ok(resampled.samples)
}

/// Return true when a slice is too short or effectively silent for ASR.
fn is_silent(samples: &[f32]) -> bool {
    samples.len() < MIN_SEGMENT_SAMPLES || samples.iter().all(|s| s.abs() <= SILENCE_THRESHOLD)
}

/// Run local Qwen3-ASR transcription on a decoded WAV payload.
pub(crate) fn transcribe_wav(cache: &Path, wav: &[u8]) -> anyhow::Result<AsrTranscript> {
    let samples = wav_to_mono_16k(wav)?;
    if is_silent(&samples) {
        return Ok(AsrTranscript {
            text: String::new(),
            language: String::new(),
        });
    }
    let model = load_inference(cache)?;
    let mut texts = Vec::new();
    let mut language = String::new();
    for chunk in samples.chunks(MAX_SEGMENT_SAMPLES) {
        if is_silent(chunk) {
            continue;
        }
        let options = TranscribeOptions::default().with_max_new_tokens(512);
        let result = model.transcribe_samples(chunk, options)?;
        let text = result.text.trim();
        if !text.is_empty() {
            texts.push(text.to_owned());
        }
        if language.is_empty() && !result.language.trim().is_empty() {
            language = result.language.trim().to_owned();
        }
    }
    Ok(AsrTranscript {
        text: texts.join(" "),
        language,
    })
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

        let total_size: u64 = FILES.iter().map(|file| file.size).sum();
        let plan = preparation::plan(&state, BACKEND, Some(MODEL)).await?;
        assert_eq!(plan.download_bytes, total_size as f64);
        assert!(!available(&state.default_cache_dir));

        let snap = snapshot(&state.default_cache_dir);
        std::fs::create_dir_all(&snap)?;
        std::fs::write(snap.join("config.json"), b"corrupted")?;
        let scan = inspect(&state.default_cache_dir).await?;
        assert!(matches!(
            scan.status,
            ResourceStatus::Missing { missing_bytes } if missing_bytes == total_size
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
        let transcript = transcribe_wav(root.path(), &wav)?;
        assert_eq!(transcript.text, "");
        assert_eq!(transcript.language, "");
        Ok(())
    }
}
