use super::*;
use crate::engine::{
    ModelPurpose, ResourceKey, ResourceState, catalog,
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

#[test]
fn reference_selection_respects_preference_only_when_both_are_ready() {
    assert_eq!(Model::default(), Model::Qwen);
    for preference in [Model::Qwen, Model::SenseVoice] {
        assert_eq!(select(preference, |_| false), None);
        assert_eq!(select(preference, |_| true), Some(preference));
        for only in [Model::SenseVoice, Model::Qwen] {
            assert_eq!(select(preference, |model| model == only), Some(only));
        }
    }
}

#[test]
fn a_failed_lazy_load_tries_only_the_other_present_model_once() -> anyhow::Result<()> {
    for first in [Model::Qwen, Model::SenseVoice] {
        let mut calls = Vec::new();
        let (actual, transcript) = with_fallback(
            first,
            |_| true,
            |model| {
                calls.push(model);
                anyhow::ensure!(model != first, "invalid digest despite matching file size");
                Ok(AsrTranscript {
                    text: "测试".into(),
                    language: "zh".into(),
                })
            },
        )?;
        assert_eq!(calls, [first, first.other()]);
        assert_eq!(actual, first.other());
        assert_eq!(transcript.text, "测试");

        calls.clear();
        let result = with_fallback(
            first,
            |_| false,
            |model| {
                calls.push(model);
                anyhow::bail!("invalid digest")
            },
        );
        assert!(result.is_err());
        assert_eq!(calls, [first]);

        calls.clear();
        let result = with_fallback(
            first,
            |_| true,
            |model| {
                calls.push(model);
                anyhow::bail!("both invalid")
            },
        );
        assert!(result.is_err());
        assert_eq!(calls, [first, first.other()]);
    }
    Ok(())
}

#[test]
fn successful_silence_does_not_probe_the_other_model() -> anyhow::Result<()> {
    let result = with_fallback(
        Model::Qwen,
        |_| panic!("unexpected fallback"),
        |_| Ok(AsrTranscript::default()),
    )?;
    assert_eq!(result, (Model::Qwen, AsrTranscript::default()));
    Ok(())
}

#[tokio::test]
async fn asr_model_inventory_reports_missing_and_detects_corruption() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let state = host(root.path());
    let registry = state.registry()?;
    assert!(Target::resolve(&registry, BACKEND, Some("unknown")).is_err());
    assert!(!ResourceKey::model(BACKEND, "unknown").valid());
    let entries = catalog::resource_entries(&state, |_, _| {}).await?;
    let rows: Vec<_> = entries
        .iter()
        .filter(|row| row.backend == BACKEND)
        .collect();
    assert_eq!(rows.len(), 2);
    let cache = &state.default_cache_dir;
    let mut fingerprints = std::collections::HashSet::new();
    for (id, manifest) in [
        ("qwen3-asr-0.6b", QwenTranscriber::manifest()),
        ("sensevoice-small-int8", SenseVoiceTranscriber::manifest()),
    ] {
        let target = Target::resolve(&registry, BACKEND, Some(id))?;
        assert_eq!(target.id(), id);
        assert!(ResourceKey::model(BACKEND, id).valid());
        let row = rows.iter().find(|row| row.model == id).unwrap();
        assert_eq!(row.purpose, ModelPurpose::Asr);
        let total_size: u64 = manifest.files.iter().map(|file| file.size).sum();
        let plan = preparation::plan(&state, BACKEND, Some(id)).await?;
        assert!(fingerprints.insert(plan.fingerprint));
        assert_eq!(plan.download_bytes, total_size as f64);
        assert_eq!(
            row.resource,
            ResourceState::Missing {
                missing_bytes: plan.download_bytes
            }
        );

        let file = cache
            .join(format!("models--{}", manifest.repo.replace('/', "--")))
            .join("snapshots")
            .join(manifest.revision)
            .join(manifest.files[0].name);
        std::fs::create_dir_all(file.parent().unwrap())?;
        std::fs::write(&file, b"corrupted")?;
        assert_eq!(
            preparation::status(&registry, BACKEND, id).await?,
            talechime::ResourceStatus::Missing {
                missing_bytes: total_size
            }
        );
        assert!(target.verify().await.is_err());
        assert_eq!(std::fs::read(file)?, b"corrupted");
    }
    assert!(!available(cache));
    assert_eq!(reference_model(cache, Model::default()), None);
    Ok(())
}

#[tokio::test]
async fn legacy_asr_tasks_belong_to_qwen_and_restore_separately() -> anyhow::Result<()> {
    let root = tempfile::tempdir()?;
    let state = host(root.path());
    let qwen = Model::Qwen.id();
    let sense = Model::SenseVoice.id();
    assert_eq!(
        serde_json::from_str::<ResourceKey>(r#"{"kind":"asr"}"#)?,
        ResourceKey::model(BACKEND, qwen)
    );
    let paused = |downloaded_bytes| ResourceState::Paused {
        downloaded_bytes,
        total_bytes: 100.,
        current_file: None,
    };
    state.record_task_state(BACKEND, qwen, paused(10.));
    assert_eq!(state.task_state(BACKEND, sense), None);
    state.record_task_state(BACKEND, sense, paused(20.));
    state.persist_resource_tasks()?;
    drop(state);

    let restored = host(root.path());
    let rows = catalog::resource_entries(&restored, |_, _| {}).await?;
    for (id, progress) in [(qwen, 10.), (sense, 20.)] {
        let row = rows
            .iter()
            .find(|row| row.backend == BACKEND && row.model == id)
            .unwrap();
        assert_eq!(row.resource, paused(progress));
    }
    restored.record_task_state(BACKEND, qwen, ResourceState::Ready);
    assert_eq!(restored.task_state(BACKEND, qwen), None);
    assert_eq!(restored.task_state(BACKEND, sense), Some(paused(20.)));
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
    let mut session = Session::default();
    for model in [
        Model::Qwen,
        Model::SenseVoice,
        Model::SenseVoice,
        Model::Qwen,
    ] {
        let (actual, transcript) = session.transcribe(model, root.path(), &wav)?;
        assert_eq!(actual, model);
        assert_eq!(transcript, AsrTranscript::default());
        assert_eq!(session.0.as_ref().map(Recognizer::model), Some(model));
    }
    assert!(root.path().read_dir()?.next().is_none());
    Ok(())
}

/// Opt in with a local cache and a short, non-silent speech WAV. Never fetches weights.
#[test]
#[ignore = "requires both cached ASR snapshots and a reference WAV"]
fn cached_reference_session_switches_recognizers() -> anyhow::Result<()> {
    let cache = std::path::PathBuf::from(std::env::var("TALETWILL_TEST_ASR_HUB")?);
    let wav = std::fs::read(std::env::var("TALETWILL_TEST_ASR_WAV")?)?;
    let mut session = Session::default();
    for model in [Model::SenseVoice, Model::Qwen, Model::SenseVoice] {
        assert_eq!(reference_model(&cache, model), Some(model));
        let (actual, transcript) = session.transcribe(model, &cache, &wav)?;
        assert_eq!(actual, model);
        assert!(!transcript.text.trim().is_empty());
        assert_eq!(session.0.as_ref().map(Recognizer::model), Some(model));
    }
    Ok(())
}

#[test]
fn result_fields_distinguish_fallback_silence_and_failure_without_content() {
    let result = (
        Model::Qwen,
        AsrTranscript {
            text: "private transcript".into(),
            language: "private language".into(),
        },
    );
    assert_eq!(
        result_fields(Model::SenseVoice, Some(&result)),
        serde_json::json!({
            "requested_model": "sensevoice", "model":"qwen3_asr", "outcome":"success",
            "mismatch":"unknown", "clone_schema":1
        })
    );
    let empty = (Model::SenseVoice, AsrTranscript::default());
    assert_eq!(
        result_fields(Model::SenseVoice, Some(&empty))["outcome"],
        "empty"
    );
    let failure = result_fields(Model::Qwen, None);
    assert!(failure["model"].is_null());
    assert_eq!(failure["outcome"], "failed");
}
