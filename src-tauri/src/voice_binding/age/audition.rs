/// Produce an unlabeled pair for human review, never a synthetic quality score.
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires cached Qwen CustomVoice and VoxCPM2 Q8 on Metal"]
async fn age_audition_pair() -> anyhow::Result<()> {
    use crate::engine::{SynthVoice, SynthesisMode, encode_wav};
    use talechime::{Device, Engine, ModelOptions, Registry, ResourceStatus};
    talechime::run_local(async {
        let root = tempfile::tempdir()?;
        let output = std::path::PathBuf::from(std::env::var("TALETWILL_AGE_PAIR")?);
        anyhow::ensure!(output.is_absolute());
        std::fs::create_dir(&output)?;
        let registry = Registry::with_storage_paths(
            root.path().join("data"),
            root.path().join("cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var("TALETWILL_HUB_CACHE")?.into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let mut cases = [
            ("qwen", crate::voice_binding::QWEN_MODEL, "uncle_fu"),
            ("voxcpm", "2b-q8_0", "cg-v1-m-clear"),
        ];
        if uuid::Uuid::new_v4().as_bytes()[0].is_multiple_of(2) {
            cases.reverse();
        }
        let mut key = String::new();
        for (letter, (backend, model, id)) in ["A", "B"].into_iter().zip(cases) {
            anyhow::ensure!(
                registry.resource_status(backend, Some(model)).await? == ResourceStatus::Ready,
                "prepare {backend} {model}"
            );
            let mut options = ModelOptions::new(backend, registry.root());
            options.model = Some(model.into());
            options.device = Device::Metal;
            options.voices = Some(root.path().join("voices"));
            let mut engine = Engine::load(&registry, options, |_| {}).await?;
            let (_send, mut cancel) = tokio::sync::watch::channel(false);
            let voice = SynthVoice::preset(
                &mut crate::engine::RenderEngine::Local(&engine),
                id,
                &mut cancel,
                || {},
            )
            .await?;
            let pcm = voice
                .synthesize(
                    &mut crate::engine::RenderEngine::Local(&engine),
                    "你先回去吧，等天亮了，我自己去渡口。",
                    None,
                    Default::default(),
                    SynthesisMode::Preview,
                    &mut cancel,
                )
                .await?;
            anyhow::ensure!(
                pcm.duration_ms()? > 0
                    && pcm.samples.iter().all(|s| s.is_finite())
                    && pcm.samples.iter().any(|s| s.abs() > 0.01)
            );
            std::fs::write(
                output.join(format!("{letter}.wav")),
                encode_wav(&pcm).map_err(anyhow::Error::msg)?,
            )?;
            key.push_str(&format!("{letter} {backend} {model} {id}\n"));
            engine.close().await?;
        }
        std::fs::write(output.join("key.txt"), key)?;
        Ok(())
    })
    .await
}
