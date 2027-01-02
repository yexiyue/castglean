//! Timing is scoped to one synthesis future, including nested narration parts.
//! Never carry audio or request strings across the analytics boundary.
use crate::engine::InferenceDevice;
use serde_json::{Value, json};
use std::{cell::Cell, time::Instant};

tokio::task_local! {
    static FIRST: (Instant, Cell<Option<u64>>);
}

pub(crate) fn pcm_ready() {
    let _ = FIRST.try_with(|(start, first)| {
        if first.get().is_none() {
            first.set(Some(start.elapsed().as_millis() as u64));
        }
    });
}

pub(crate) async fn timed<T>(future: impl Future<Output = T>) -> (T, Option<u64>) {
    FIRST
        .scope((Instant::now(), Cell::new(None)), async {
            let value = future.await;
            (value, FIRST.with(|(_, first)| first.get()))
        })
        .await
}

pub(crate) fn profile(
    app: &tauri::AppHandle,
    device: InferenceDevice,
    backend: &str,
    model: &str,
) -> Option<crate::engine::rocm::Profile> {
    if device == InferenceDevice::Rocm {
        crate::engine::rocm::profile(app, backend, model)
    } else {
        None
    }
}

pub(crate) fn dimensions(
    fields: &mut Value,
    backend: &str,
    model: &str,
    device: InferenceDevice,
    profile: Option<&crate::engine::rocm::Profile>,
) {
    if let Some(profile) = profile {
        fields["gpu_arch"] = json!(profile.gpu_arch);
        fields["vram_gib_band"] = json!(profile.vram_gib_band);
    }
    fields["engine_rev"] = json!(if device == InferenceDevice::Cuda {
        env!("CUDA_REV")
    } else {
        env!("SDK_REV")
    });
    fields["device"] = json!(device.as_str());
    fields["backend"] = json!(if super::known_backend(backend) {
        backend
    } else {
        "other"
    });
    fields["model_code"] = match (backend, model) {
        (
            "qwen",
            "0.6b-base" | "1.7b-base" | "0.6b-customvoice" | "1.7b-customvoice"
            | "1.7b-voicedesign",
        )
        | ("voxcpm", "2b-bf16" | "2b-q8_0")
        | ("omnivoice", "0.6b")
        | ("kokoro", "1.1-zh-g2pw")
        | ("indextts", "2.5")
        | ("cosyvoice3", "0.5b")
        | ("moss", "nano-candle" | "realtime-1.7b") => json!(model),
        _ => json!("other"),
    };
    fields["pcm_delivery"] = json!(match device {
        InferenceDevice::Cuda | InferenceDevice::Rocm => "worker_unit",
        _ => "local_stream",
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dimensions_are_bounded_and_worker_revisions_are_separate() {
        let mut fields = json!({});
        dimensions(
            &mut fields,
            "PRIVATE",
            "/private/path",
            InferenceDevice::Cuda,
            None,
        );
        assert_eq!(fields["backend"], "other");
        assert_eq!(fields["model_code"], "other");
        assert_eq!(fields["engine_rev"], env!("CUDA_REV"));
        dimensions(
            &mut fields,
            "voxcpm",
            "2b-q8_0",
            InferenceDevice::Rocm,
            Some(&crate::engine::rocm::Profile {
                gpu_arch: "gfx1200".into(),
                vram_gib_band: "16_31",
            }),
        );
        assert_eq!(fields["engine_rev"], env!("SDK_REV"));
        assert_eq!(fields["gpu_arch"], "gfx1200");
        assert_eq!(fields["vram_gib_band"], "16_31");
        assert_eq!(fields["pcm_delivery"], "worker_unit");
        assert_eq!(fields["model_code"], "2b-q8_0");
    }
    #[tokio::test]
    async fn first_block_is_scoped_and_missing_is_not_zero() {
        pcm_ready();
        let (nested, outer) = timed(async {
            pcm_ready();
            let first = FIRST.with(|(_, c)| c.get());
            pcm_ready();
            assert_eq!(FIRST.with(|(_, c)| c.get()), first);
            timed(async {}).await.1
        })
        .await;
        assert!(outer.is_some());
        assert_eq!(nested, None);
        assert_eq!(timed(async {}).await.1, None);
    }
}

#[cfg(all(test, target_os = "macos"))]
#[tokio::test(flavor = "current_thread")]
#[ignore = "requires cached Qwen 0.6B CustomVoice, VoxCPM2 Q8 and OmniVoice"]
async fn local_gpu_first_pcm() -> anyhow::Result<()> {
    use crate::engine::{RenderEngine, SynthVoice, SynthesisMode};
    use talechime::{Device, Engine, ModelOptions, Registry, ResourceStatus};
    talechime::run_local(async {
        let root = tempfile::tempdir()?;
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
        let device = match std::env::var("TALETWILL_TEST_GPU").as_deref() {
            Ok("vulkan") => Device::Vulkan,
            Ok("metal") => Device::Metal,
            _ => anyhow::bail!("set TALETWILL_TEST_GPU to metal or vulkan"),
        };
        for (backend, model, id) in [
            ("qwen", "0.6b-customvoice", "vivian"),
            ("voxcpm", "2b-q8_0", "cg-v1-m-clear"),
            ("omnivoice", "0.6b", "narrator"),
        ] {
            anyhow::ensure!(
                registry.resource_status(backend, Some(model)).await? == ResourceStatus::Ready,
                "prepare {backend} {model}"
            );
            anyhow::ensure!(
                registry
                    .available_devices_for(backend, Some(model))
                    .contains(&device),
                "{backend} {device:?} unavailable"
            );
            let mut options = ModelOptions::new(backend, registry.root());
            options.model = Some(model.into());
            options.device = device;
            options.voices = Some(root.path().join("voices"));
            let mut engine = Engine::load(&registry, options, |_| {}).await?;
            let (_sender, mut cancel) = tokio::sync::watch::channel(false);
            let mut render = RenderEngine::Local(&engine);
            let voice = SynthVoice::preset(&mut render, id, &mut cancel, || {}).await?;
            let start = Instant::now();
            let (pcm, first) = timed(voice.synthesize(
                &mut render,
                "清晨，钟声响起。",
                None,
                Default::default(),
                SynthesisMode::Preview,
                &mut cancel,
            ))
            .await;
            let pcm = pcm?;
            let elapsed = start.elapsed().as_millis() as u64;
            anyhow::ensure!(first.is_some_and(|ms| ms <= elapsed));
            anyhow::ensure!(
                pcm.duration_ms()? > 0
                    && pcm.samples.iter().all(|s| s.is_finite())
                    && pcm.samples.iter().any(|s| s.abs() > 0.01)
            );
            println!(
                "{device:?} {backend} first={first:?} synth={elapsed} audio={}",
                pcm.duration_ms()?
            );
            engine.close().await?;
        }
        Ok(())
    })
    .await
}
