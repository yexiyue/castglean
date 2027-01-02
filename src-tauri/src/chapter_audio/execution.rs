//! 章节顺序合成。推理对象不离开引擎专用线程；循环对合成接口泛型，
//! 失败、取消与拼接顺序可在不加载模型的情况下验证。
#[cfg(test)]
use super::plan::UnitConfig;
use super::wav::write_wav;
use super::{
    plan::EngineConfig,
    store::{self, ChapterAudioState, Finish},
    style::NarrationStyle,
    types::*,
};
use crate::database::entity::chapter_audio_run as run;
use crate::engine::{
    EmotionSession, InferenceDevice, RenderEngine, SynthVoice, SynthesisMode, cancelled,
};
use sea_orm::DatabaseConnection;
use std::{collections::HashMap, rc::Rc, sync::Arc};
use talechime::{Engine, ModelOptions, Pcm};
use tauri::Manager;
use tokio::sync::{Semaphore, watch};

pub(super) mod memory;

/// 宿主生成的稳定失败码；界面按码映射文案，不展示底层异常原文。
pub(super) mod code {
    pub const PREPARING: &str = "preparing_resources";
    pub const SOURCE: &str = "source_unavailable";
    pub const ENGINE: &str = "engine_load_failed";
    pub const SYNTHESIS: &str = "unit_synthesis_failed";
    pub const WRITE: &str = "audio_write_failed";
    pub const CONCAT: &str = "concat_failed";
    pub const NO_AUDIO: &str = "no_speakable_text";
}

/// 诊断详情截断：足够定位问题，不把整段后端输出写进数据库。
fn brief(detail: &str) -> String {
    detail.chars().take(500).collect()
}

/// Per-call inputs never change the identity of the loaded speech engine.
struct Utterance<'a> {
    continuous: bool,
    text: &'a str,
    voice: &'a str,
    reference: Option<&'a super::plan::Reference>,
    style: Option<&'a str>,
}

trait UnitSynth {
    async fn close(&mut self) -> anyhow::Result<()> {
        Ok(())
    }

    fn needs_load(&self, _config: &EngineConfig) -> bool {
        false
    }

    async fn load(&mut self, _config: EngineConfig) -> anyhow::Result<()> {
        Ok(())
    }

    async fn select_loaded(&mut self, _config: &EngineConfig) -> anyhow::Result<()> {
        Ok(())
    }

    async fn synthesize(&mut self, utterance: Utterance<'_>) -> anyhow::Result<Pcm>;
}

#[cfg(test)]
struct EngineSynth<'a>(&'a Engine);

#[cfg(test)]
impl UnitSynth for EngineSynth<'_> {
    async fn synthesize(&mut self, utterance: Utterance<'_>) -> anyhow::Result<Pcm> {
        let (_tx, mut cancel) = watch::channel(false);
        synthesize_unit(
            &mut RenderEngine::Local(self.0),
            &mut HashMap::new(),
            utterance,
            &mut cancel,
            Default::default(),
        )
        .await
    }
}

async fn synthesize_unit(
    engine: &mut RenderEngine<'_>,
    installed: &mut HashMap<String, String>,
    Utterance {
        continuous,
        text,
        voice,
        style,
        reference,
    }: Utterance<'_>,
    cancel: &mut watch::Receiver<bool>,
    options: talechime::SynthesisOptions,
) -> anyhow::Result<Pcm> {
    if *cancel.borrow() {
        anyhow::bail!("cancelled");
    }
    let selected = match reference {
        None => SynthVoice::preset(engine, voice, cancel, || {}).await?,
        Some(reference) => {
            let caps = engine.capabilities()?;
            if !caps.cloning || reference.id != voice || style.is_some() {
                anyhow::bail!("invalid clone configuration");
            }
            // The cache belongs to this loaded engine. A different reference, or
            // re-opening an evicted model, goes through verified installation.
            if let Some(id) = installed
                .get(&reference.fingerprint)
                .filter(|id| caps.voices.contains(id))
            {
                SynthVoice::Direct(id.clone())
            } else {
                let candidate = reference
                    .candidate(engine.library()?)
                    .map_err(anyhow::Error::msg)?;
                let id = engine.install(&candidate, cancel).await?;
                installed.insert(reference.fingerprint.clone(), id.clone());
                SynthVoice::Direct(id)
            }
        }
    };
    selected
        .synthesize(
            engine,
            text,
            style.map(str::to_owned),
            options,
            if continuous {
                SynthesisMode::Planned
            } else {
                SynthesisMode::Chapter
            },
            cancel,
        )
        .await
}

async fn install_readback(
    engine: &mut Engine,
    registry: &talechime::Registry,
) -> anyhow::Result<bool> {
    let caps = engine.capabilities()?;
    if caps.backend == "moss"
        && caps.model.as_deref() == Some("nano-candle")
        && crate::engine::asr_available(registry.downloads().cache_dir())
    {
        match talechime::load_cached_readback(Default::default(), registry.downloads()).await {
            Ok(pair) => {
                engine.set_verifier(Rc::new(pair.review_insertions_and_deletions()))?;
                return Ok(true);
            }
            Err(_) => tracing::debug!(event = "nano_cached_readback_unavailable"),
        }
    }
    Ok(false)
}

fn unit_options(readback: bool, text: &str) -> talechime::SynthesisOptions {
    let mut options = talechime::SynthesisOptions::default();
    if readback && crate::tts_routing::Language::of(text) == crate::tts_routing::Language::Chinese {
        options.verification.timeout_ms = 120_000;
        options.verification.policy = talechime::VerificationPolicy::Gate {
            max_retries: 1,
            strict_suspect: false,
        };
    }
    options
}

enum LoadedModel {
    Local(Box<Engine>, HashMap<String, String>, bool),
    #[cfg(any(windows, target_os = "linux"))]
    Isolated(
        Box<crate::engine::gpu_client::GpuSession>,
        HashMap<String, String>,
    ),
}

// A second CPU model is optional. Preserve headroom for loading and synthesis.
const CPU_CACHE_ADMISSION: u64 = 8 << 30;
const CPU_CACHE_RESERVE: u64 = 4 << 30;

struct ChapterSynth {
    #[cfg(any(windows, target_os = "linux"))]
    app: tauri::AppHandle,
    registry: talechime::Registry,
    voices: std::path::PathBuf,
    cancel: watch::Receiver<bool>,
    loaded: Option<(EngineConfig, LoadedModel)>,
    standby: Option<(EngineConfig, LoadedModel)>,
    cpu_cache_enabled: bool,
    #[cfg(test)]
    memory_override: Option<Box<dyn Fn() -> u64>>,
    #[cfg(test)]
    load_count: usize,
    #[cfg(test)]
    benchmark_seed: Option<u64>,
}

impl ChapterSynth {
    fn new(
        registry: talechime::Registry,
        voices: std::path::PathBuf,
        #[cfg(any(windows, target_os = "linux"))] app: tauri::AppHandle,
        cancel: watch::Receiver<bool>,
    ) -> Self {
        Self {
            registry,
            voices,
            #[cfg(any(windows, target_os = "linux"))]
            app,
            cancel,
            loaded: None,
            standby: None,
            cpu_cache_enabled: true,
            #[cfg(test)]
            memory_override: None,
            #[cfg(test)]
            load_count: 0,
            #[cfg(test)]
            benchmark_seed: None,
        }
    }

    fn fall_back_to_single(&mut self, reason: &'static str) {
        if std::mem::take(&mut self.cpu_cache_enabled) {
            tracing::info!(event = "chapter_cpu_model_cache_fallback", reason);
        }
    }

    async fn close_model(model: Option<(EngineConfig, LoadedModel)>) -> anyhow::Result<()> {
        match model {
            Some((_, LoadedModel::Local(mut engine, _, _))) => {
                engine.close().await.map_err(anyhow::Error::from)
            }
            #[cfg(any(windows, target_os = "linux"))]
            Some((_, LoadedModel::Isolated(session, _))) => session.close().await,
            None => Ok(()),
        }
    }

    fn has_headroom(&self, minimum: u64) -> bool {
        if !self.cpu_cache_enabled {
            return false;
        }
        #[cfg(test)]
        if let Some(probe) = &self.memory_override {
            return probe() >= minimum;
        }
        memory::available_bytes().is_some_and(|bytes| bytes >= minimum)
    }

    async fn release_standby_under_pressure(&mut self) -> anyhow::Result<()> {
        if self.standby.is_some() && !self.has_headroom(CPU_CACHE_RESERVE) {
            self.fall_back_to_single("low_reserve");
            Self::close_model(self.standby.take()).await?;
        }
        Ok(())
    }

    async fn open(&mut self, config: &EngineConfig) -> anyhow::Result<LoadedModel> {
        if *self.cancel.borrow() {
            return Err(anyhow::anyhow!("cancelled"));
        }
        if crate::engine::catalog::text_revision(&self.registry, &config.backend, &config.model)
            .as_deref()
            != Some(&config.text_semantics)
        {
            return Err(anyhow::anyhow!(
                "frozen model resources or text processing have changed"
            ));
        }
        if matches!(config.device, InferenceDevice::Cuda | InferenceDevice::Rocm) {
            #[cfg(not(any(windows, target_os = "linux")))]
            return Err(anyhow::anyhow!("CUDA runtime unavailable"));
            #[cfg(any(windows, target_os = "linux"))]
            return crate::engine::gpu_client::load_isolated(
                config.device,
                &self.app,
                &self.registry,
                &self.voices,
                &config.backend,
                &config.model,
                &mut self.cancel,
            )
            .await
            .map(Box::new)
            .map(|session| LoadedModel::Isolated(session, HashMap::new()));
        }
        let mut options = ModelOptions::new(&config.backend, self.registry.root());
        options.model = Some(config.model.clone());
        options.voices = Some(self.voices.clone());
        options.device = config.device.into();
        #[cfg(test)]
        {
            self.load_count += 1;
        }
        let mut engine = Engine::load(&self.registry, options, |_| {}).await?;
        let readback =
            !*self.cancel.borrow() && install_readback(&mut engine, &self.registry).await?;
        Ok(LoadedModel::Local(
            Box::new(engine),
            HashMap::new(),
            readback,
        ))
    }
}

impl UnitSynth for ChapterSynth {
    async fn close(&mut self) -> anyhow::Result<()> {
        let active = Self::close_model(self.loaded.take()).await;
        let standby = Self::close_model(self.standby.take()).await;
        active.and(standby)
    }

    fn needs_load(&self, config: &EngineConfig) -> bool {
        !self
            .loaded
            .iter()
            .chain(self.standby.iter())
            .any(|(key, _)| key == config)
    }

    async fn select_loaded(&mut self, config: &EngineConfig) -> anyhow::Result<()> {
        if self.standby.as_ref().is_some_and(|(key, _)| key == config) {
            std::mem::swap(&mut self.loaded, &mut self.standby);
            tracing::debug!(event = "chapter_cpu_model_cache_hit", backend = %config.backend, model = %config.model);
        }
        self.release_standby_under_pressure().await
    }

    async fn load(&mut self, config: EngineConfig) -> anyhow::Result<()> {
        self.release_standby_under_pressure().await?;
        Self::close_model(self.standby.take()).await?;
        let cpu_pair = config.device == InferenceDevice::Cpu
            && self
                .loaded
                .as_ref()
                .is_some_and(|(key, _)| key.device == InferenceDevice::Cpu);
        let retain = cpu_pair && self.has_headroom(CPU_CACHE_ADMISSION);
        if !retain {
            if cpu_pair {
                self.fall_back_to_single("insufficient_headroom");
            }
            Self::close_model(self.loaded.take()).await?;
        }
        let model = match self.open(&config).await {
            Err(_) if retain && !*self.cancel.borrow() => {
                self.fall_back_to_single("load_failed");
                Self::close_model(self.loaded.take()).await?;
                self.open(&config).await?
            }
            result => result?,
        };
        self.standby = self.loaded.replace((config, model));
        self.release_standby_under_pressure().await
    }

    async fn synthesize(&mut self, utterance: Utterance<'_>) -> anyhow::Result<Pcm> {
        let continuous = utterance.continuous;
        let (mut engine, installed, readback) = match self.loaded.as_mut().map(|(_, model)| model) {
            Some(LoadedModel::Local(engine, installed, readback)) => {
                (RenderEngine::Local(engine), installed, *readback)
            }
            #[cfg(any(windows, target_os = "linux"))]
            Some(LoadedModel::Isolated(session, installed)) => {
                let readback = session.readback;
                (RenderEngine::Isolated(session), installed, readback)
            }
            None => anyhow::bail!("no model loaded"),
        };
        #[cfg_attr(not(test), allow(unused_mut))]
        let mut options = unit_options(readback, utterance.text);
        #[cfg(test)]
        if let Some(seed) = self.benchmark_seed {
            options.seed = talechime::SeedPolicy::Pinned(seed);
        }
        let mut pcm =
            synthesize_unit(&mut engine, installed, utterance, &mut self.cancel, options).await?;
        if continuous {
            super::pauses::compact(&mut pcm);
        }
        Ok(pcm)
    }
}

struct ChapterRun<'a> {
    app: Option<&'a tauri::AppHandle>,
    db: &'a DatabaseConnection,
    state: &'a ChapterAudioState,
    run_id: &'a str,
}

/// 逐单元合成并持久化，返回前写入终态。已完成单元在失败/取消后保留；
/// 续跑时已完成与空白占位单元直接跳过，只补失败/未做的部分。
async fn drive<S: UnitSynth>(
    run: ChapterRun<'_>,
    text: &str,
    session: impl FnOnce() -> Option<Arc<EmotionSession>>,
    synth: &mut S,
    cancel: &mut watch::Receiver<bool>,
    notify: &impl Fn(run::Model),
) -> Result<(), ChapterAudioError> {
    let ChapterRun {
        app,
        db,
        state,
        run_id,
    } = run;
    tokio::fs::create_dir_all(state.run_dir(run_id))
        .await
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    let run = store::find(db, run_id).await?;
    let preference = app.and_then(crate::engine::acceleration::preference);
    let started = std::time::Instant::now();
    let wait_ms = if run.completed_units == 0 {
        crate::timestamp::unix_seconds()
            .parse::<u64>()
            .ok()
            .zip(run.created_at.parse::<u64>().ok())
            .map_or(0.0, |(now, admitted)| {
                now.saturating_sub(admitted).min(600) as f64 * 1000.0
            })
    } else {
        0.0
    };
    let mut first_new_audio = true;
    if run.status == "queued" {
        notify(store::set_stage(db, run_id, ChapterAudioStatus::Running, "loading").await?);
    }
    let units = store::units(db, run_id).await?;
    let chapter_start = store::chapter_start(&units);
    let emotion = std::cell::LazyCell::new(session);
    for unit in units {
        if *cancel.borrow() {
            notify(
                store::finish(
                    db,
                    run_id,
                    terminal(ChapterAudioStatus::Cancelled, None, None, None),
                )
                .await?,
            );
            return Ok(());
        }
        let index = u32::try_from(unit.index).map_err(|_| ChapterAudioError::InvalidData)?;
        // 续跑：已定单元（含空白占位经首次通过后的计数）不重做。
        match unit.status.as_str() {
            "done" => continue,
            "empty" => {
                notify(store::complete_unit(db, run_id, &unit.id, None).await?);
                continue;
            }
            _ => {}
        }
        let fail = async |code: &'static str, detail: Option<String>| Finish {
            status: ChapterAudioStatus::Failed,
            error: Some(code),
            detail,
            failed: Some((unit.id.as_str(), index)),
            product: None,
            settled: None,
        };
        let Some(slice) = text.get(unit.range_start as usize..unit.range_end as usize) else {
            tracing::error!(name: "host.chapter_source_range_invalid", event = "chapter_source_range_invalid");
            notify(store::finish(db, run_id, fail(code::SOURCE, None).await).await?);
            return Ok(());
        };
        let Some(mut config) = store::unit_config(&run, &unit, chapter_start) else {
            tracing::error!(name: "host.chapter_config_invalid", event = "chapter_config_invalid");
            notify(
                store::finish(
                    db,
                    run_id,
                    fail(
                        code::ENGINE,
                        Some("invalid frozen model configuration".into()),
                    )
                    .await,
                )
                .await?,
            );
            return Ok(());
        };
        let needs_load = synth.needs_load(&config.engine);
        let pending = matches!(config.style, NarrationStyle::Pending { .. });
        let stage = if needs_load {
            "loading"
        } else if pending {
            "analyzing_tone"
        } else {
            "generating"
        };
        let executing = store::begin_unit(db, run_id, index, stage).await?;
        let cancelling = executing.status == "cancelling";
        notify(executing);
        if cancelling {
            continue;
        }
        let epoch = app.and_then(crate::telemetry::analytics_epoch);
        let profile = app.filter(|_| epoch.is_some()).and_then(|app| {
            crate::telemetry::inference::profile(
                app,
                config.engine.device,
                &config.engine.backend,
                &config.engine.model,
            )
        });
        let capture = |name: &'static str, mut fields: serde_json::Value| {
            if let (Some(app), Some(epoch)) = (app, epoch.as_ref()) {
                fields["device_preference"] = preference.map_or("auto", |d| d.as_str()).into();
                crate::telemetry::inference::dimensions(
                    &mut fields,
                    &config.engine.backend,
                    &config.engine.model,
                    config.engine.device,
                    profile.as_ref(),
                );
                fields["cold_load"] = needs_load.into();
                crate::telemetry::capture_owned(app, epoch, name, fields);
            }
        };
        let selecting = std::time::Instant::now();
        let selected = if needs_load {
            synth.load(config.engine.clone()).await
        } else {
            synth.select_loaded(&config.engine).await
        };
        let load_ms = if needs_load {
            selecting.elapsed().as_secs_f64() * 1000.0
        } else {
            0.0
        };
        if *cancel.borrow() {
            continue;
        }
        if let Err(detail) = selected {
            capture(
                "chapter_inference_failed",
                serde_json::json!({"stage":"load","load_ms":load_ms}),
            );
            if let Some(app) = app {
                crate::telemetry::Failure::Load(
                    &config.engine.backend,
                    config.engine.device,
                    &detail,
                )
                .capture(app);
            }
            notify(
                store::finish(
                    db,
                    run_id,
                    fail(code::ENGINE, Some(brief(&detail.to_string()))).await,
                )
                .await?,
            );
            return Ok(());
        }
        if needs_load {
            let stage = if pending {
                "analyzing_tone"
            } else {
                "generating"
            };
            let executing = store::begin_unit(db, run_id, index, stage).await?;
            let cancelling = executing.status == "cancelling";
            notify(executing);
            if cancelling {
                continue;
            }
        }
        let mut report = config.report.unwrap_or_default();
        report.load_ms = crate::generation::millis(load_ms);
        if pending {
            let prefix = text
                .get(chapter_start as usize..unit.range_start as usize)
                .ok_or(ChapterAudioError::InvalidData)?;
            config
                .style
                .resolve_pending(emotion.as_ref(), prefix, slice, &mut report)
                .await;
            config.report = Some(report);
            store::freeze_style(db, &unit, &config).await?;
            notify(store::begin_unit(db, run_id, index, "generating").await?);
            if *cancel.borrow() {
                continue;
            }
        }
        let engine = &config.engine;
        let instruction = config
            .style
            .instruction(&engine.backend, &engine.model, &unit.voice);
        report.annotated = u32::from(matches!(
            config.style,
            NarrationStyle::Resolved { context: None, .. }
        ));
        report.explicit = u32::from(matches!(config.style, NarrationStyle::Explicit { .. }));
        report.directed = u32::from(instruction.is_some());
        // Device routing samples measure speech synthesis only.
        let unit_started = std::time::Instant::now();
        let (result, first_pcm_ms) =
            crate::telemetry::inference::timed(synth.synthesize(Utterance {
                continuous: config.narration == Some(super::plan::NarrationRevision::ContinuousV2),
                text: slice,
                voice: &unit.voice,
                reference: config.reference.as_ref(),
                style: instruction,
            }))
            .await;
        let synth_ms = unit_started.elapsed().as_secs_f64() * 1000.0;
        let pcm = match result {
            Ok(pcm) => pcm,
            Err(_) if *cancel.borrow() => continue,
            Err(detail) => {
                tracing::error!(
                    target: "reported",
                    event = "unit_failed",
                    run_id,
                    unit = index,
                    error_code = code::SYNTHESIS,
                    duration_ms = unit_started.elapsed().as_millis() as u64,
                );
                if let Some(app) = app {
                    capture(
                        "chapter_inference_failed",
                        serde_json::json!({"stage":"synthesis","load_ms":load_ms,"synth_ms":synth_ms}),
                    );
                    crate::telemetry::Failure::Synthesis(&engine.backend, engine.device, &detail)
                        .capture(app);
                }
                notify(
                    store::finish(
                        db,
                        run_id,
                        fail(code::SYNTHESIS, Some(brief(&detail.to_string()))).await,
                    )
                    .await?,
                );
                return Ok(());
            }
        };
        let path = state.unit_path(run_id, index);
        let destination = path.clone();
        let written = tokio::task::spawn_blocking(move || write_wav(&destination, &pcm)).await;
        let Ok(Ok(duration_ms)) = written else {
            capture(
                "chapter_inference_failed",
                serde_json::json!({"stage":"write","load_ms":load_ms,"synth_ms":synth_ms}),
            );
            tracing::error!(
                event = "unit_write_failed",
                run_id,
                unit = index,
                error_code = code::WRITE,
                duration_ms = unit_started.elapsed().as_millis() as u64,
            );
            notify(store::finish(db, run_id, fail(code::WRITE, None).await).await?);
            return Ok(());
        };
        let media = store::media_id();
        let bytes = tokio::fs::metadata(&path)
            .await
            .map(|meta| meta.len())
            .unwrap_or(0);
        report.synth_ms = crate::generation::millis(synth_ms);
        report.audio_ms = crate::generation::millis(duration_ms);
        config.report = Some(report);
        let completed = store::complete_measured(
            db,
            run_id,
            &unit.id,
            Some((&media, duration_ms)),
            Some(&config),
        )
        .await
        .inspect_err(|error| {
            tracing::error!(
                target: "reported", event = "unit_persist_failed",
                run_id,
                unit = index,
                error_code = %error,
                duration_ms = unit_started.elapsed().as_millis() as u64,
            );
        })?;
        state.publish_media(&media, path);
        tracing::debug!(
            target: "perf",
            event = "unit_completed",
            run_id,
            unit = index,
            audio_duration_ms = duration_ms,
            duration_ms = unit_started.elapsed().as_millis() as u64,
            bytes,
        );
        // Timestamp the committed clip before notifying a player that can start
        // immediately. A later cancellation does not undo this unit.
        if epoch.is_some() {
            let rtf = if duration_ms > 0.0 {
                (synth_ms / duration_ms * 1000.0).round() / 1000.0
            } else {
                0.0
            };
            capture(
                "synthesis_completed",
                serde_json::json!({
                    "synth_ms":synth_ms, "load_ms":load_ms, "first_pcm_ms":first_pcm_ms,
                    "duration_ms": unit_started.elapsed().as_millis() as u64,
                    "audio_duration_ms": duration_ms,
                    "rtf": rtf,
                    "char_bucket": crate::telemetry::char_bucket(slice.chars().count()),
                }),
            );
        }
        notify(completed);
        if let (Some(app), Some(reference)) = (app, &config.reference)
            && duration_ms.is_finite()
            && duration_ms > 0.0
            && let Some(narrator) = super::listening::narrator(&unit)
        {
            crate::telemetry::cloning::synthesized(
                app,
                &reference.id,
                &reference.fingerprint,
                narrator,
                &engine.backend,
                &engine.model,
                engine.device.as_str(),
            );
        }
        if !*cancel.borrow() {
            let first_ms = (first_new_audio && run.completed_units == 0)
                .then(|| wait_ms + started.elapsed().as_secs_f64() * 1000.0);
            first_new_audio = false;
            if let Err(error) = crate::tts_routing::sample(
                db,
                crate::tts_routing::Sample {
                    backend: &engine.backend,
                    model: &engine.model,
                    revision: &engine.text_semantics,
                    device: engine.device.as_str(),
                    cold: needs_load,
                    preview: false,
                    wait_ms: first_ms.map_or(0.0, |_| wait_ms),
                    load_ms,
                    first_ms,
                    synth_ms,
                    audio_ms: duration_ms,
                },
            )
            .await
            {
                tracing::debug!(%error, "could not record chapter synthesis timing");
            }
        }
    }
    if *cancel.borrow() {
        notify(
            store::finish(
                db,
                run_id,
                terminal(ChapterAudioStatus::Cancelled, None, None, None),
            )
            .await?,
        );
        return Ok(());
    }
    // A worker can fail after returning the last PCM. Reap it before publishing the chapter.
    if let Err(error) = synth.close().await {
        tracing::error!(event = "chapter_engine_close_failed", run_id);
        notify(
            store::finish(
                db,
                run_id,
                terminal(
                    ChapterAudioStatus::Failed,
                    Some(code::SYNTHESIS),
                    Some(brief(&error.to_string())),
                    None,
                ),
            )
            .await?,
        );
        return Ok(());
    }
    // 产物以终局行状态为准（续跑时包含此前已完成的单元）。
    let produced = store::units(db, run_id)
        .await?
        .into_iter()
        .filter(|unit| unit.status == "done")
        .map(|unit| state.unit_path(run_id, u32::try_from(unit.index).unwrap_or_default()))
        .collect::<Vec<_>>();
    if produced.is_empty() {
        tracing::warn!(name: "host.chapter_no_audio", event = "chapter_no_audio");
        notify(
            store::finish(
                db,
                run_id,
                terminal(ChapterAudioStatus::Failed, Some(code::NO_AUDIO), None, None),
            )
            .await?,
        );
        return Ok(());
    }
    if produced.iter().any(|path| !path.is_file()) {
        tracing::error!(
            event = "kept_audio_missing",
            run_id,
            error_code = code::CONCAT,
        );
        notify(
            store::finish(
                db,
                run_id,
                terminal(
                    ChapterAudioStatus::Failed,
                    Some(code::WRITE),
                    Some("kept unit audio is missing".into()),
                    None,
                ),
            )
            .await?,
        );
        return Ok(());
    }
    notify(store::set_stage(db, run_id, ChapterAudioStatus::Running, "concatenating").await?);
    let path = state.final_path(run_id);
    let settled = None;
    let destination = path.clone();
    let compose_cancel = cancel.clone();
    let concatenated = tokio::task::spawn_blocking(move || {
        super::export::materialize(&produced, &destination, || *compose_cancel.borrow())
    })
    .await
    .map_err(|error| error.to_string())
    .and_then(|result| result.map_err(|error| format!("{error:?}")));
    let finish = match concatenated {
        _ if *cancel.borrow() => {
            store::finish(
                db,
                run_id,
                terminal(ChapterAudioStatus::Cancelled, None, None, None),
            )
            .await?
        }
        Ok(duration_ms) => {
            let media = store::media_id();
            state.publish_media(&media, path);
            store::finish(
                db,
                run_id,
                Finish {
                    status: ChapterAudioStatus::Succeeded,
                    error: None,
                    detail: None,
                    failed: None,
                    product: Some((&media, duration_ms)),
                    settled,
                },
            )
            .await?
        }
        Err(detail) => {
            tracing::error!(event = "concat_failed", run_id, error_code = code::CONCAT,);
            store::finish(
                db,
                run_id,
                terminal(
                    ChapterAudioStatus::Failed,
                    Some(code::CONCAT),
                    Some(brief(&detail.to_string())),
                    settled,
                ),
            )
            .await?
        }
    };
    notify(finish);
    Ok(())
}

fn terminal(
    status: ChapterAudioStatus,
    error: Option<&'static str>,
    detail: Option<String>,
    settled: Option<u32>,
) -> Finish<'static> {
    Finish {
        status,
        error,
        detail,
        failed: None,
        product: None,
        settled,
    }
}

/// 引擎线程入口：与试听共用推理闸门串行执行，结束后才释放在途登记。
pub(crate) async fn run(app: tauri::AppHandle, run_id: String, gate: Rc<Semaphore>) {
    let state = app.state::<ChapterAudioState>();
    let db = app.state::<DatabaseConnection>().inner().clone();
    let Some(mut cancel) = state.cancellation(&run_id) else {
        return;
    };
    let started = std::time::Instant::now();
    // 事件经单一转发任务按序发出；视图读取失败只丢事件，快照查询仍是权威。
    let (updates, mut pending) = tokio::sync::mpsc::unbounded_channel::<run::Model>();
    let forwarder = tokio::task::spawn_local({
        let (app, db) = (app.clone(), db.clone());
        async move {
            while let Some(row) = pending.recv().await {
                let state = app.state::<ChapterAudioState>();
                super::emit_update(&app, &state, &db, &row).await;
            }
        }
    });
    let notify = |row: run::Model| {
        if updates.send(row).is_err() {
            tracing::debug!(run_id, "chapter audio update receiver closed");
        }
    };
    let permit = tokio::select! {
        permit = gate.acquire() => permit.ok(),
        _ = cancelled(&mut cancel) => None,
    };
    let outcome: Result<(), ChapterAudioError> = async {
        if permit.is_none() || *cancel.borrow() {
            notify(
                store::finish(
                    &db,
                    &run_id,
                    terminal(ChapterAudioStatus::Cancelled, None, None, None),
                )
                .await?,
            );
            return Ok(());
        }
        let row = store::set_stage(&db, &run_id, ChapterAudioStatus::Running, "loading").await?;
        notify(row.clone());
        let failed = |code, detail: Option<String>| {
            terminal(ChapterAudioStatus::Failed, Some(code), detail, None)
        };
        let engine_state = app.state::<crate::engine::EngineState>();
        if engine_state.active_preparations().unwrap_or(1) > 0 {
            notify(store::finish(&db, &run_id, failed(code::PREPARING, None)).await?);
            return Ok(());
        }
        let sources = store::sources_root(&crate::storage::data(&app));
        let digest = row.source_sha256;
        let Ok(Ok(text)) = tokio::task::spawn_blocking(move || {
            crate::project::source_asset_text(&sources, &digest)
        })
        .await
        else {
            tracing::error!(name: "host.chapter_source_unavailable", event = "chapter_source_unavailable");
            notify(store::finish(&db, &run_id, failed(code::SOURCE, None)).await?);
            return Ok(());
        };
        let Ok(registry) = engine_state.registry() else {
            tracing::error!(name: "host.chapter_registry_failed", event = "chapter_registry_failed");
            notify(store::finish(&db, &run_id, failed(code::ENGINE, None)).await?);
            return Ok(());
        };
        let cache = registry.downloads().cache_dir().to_owned();
        let mut synth = ChapterSynth::new(
            registry,
            engine_state.voice_library_root(),
            #[cfg(any(windows, target_os = "linux"))]
            app.clone(),
            cancel.clone(),
        );
        let driven = drive(
            ChapterRun {
                app: Some(&app),
                db: &db,
                state: &state,
                run_id: &run_id,
            },
            &text,
            || engine_state.emotion_pool.session(&cache),
            &mut synth,
            &mut cancel,
            &notify,
        )
        .await;
        // Also drain models when drive returned early on cancellation or failure.
        if synth.close().await.is_err() {
            tracing::warn!(event = "chapter_engine_close_failed", run_id);
        }
        driven
    }
    .await;
    let mut needs_recovery = false;
    if outcome.is_err() {
        tracing::error!(name: "host.chapter_execution_failed", event = "chapter_execution_failed");
        match store::finish(
            &db,
            &run_id,
            terminal(ChapterAudioStatus::Failed, Some(code::WRITE), None, None),
        )
        .await
        {
            Ok(row) => notify(row),
            Err(error) => {
                tracing::warn!(%error, run_id, "chapter audio terminal write failed");
                needs_recovery = true;
            }
        }
    }
    let mut terminal_row = if needs_recovery {
        None
    } else {
        store::find(&db, &run_id).await.ok()
    };
    drop(permit);
    state.finish(&run_id);
    if needs_recovery {
        terminal_row = store::retry_reconcile(&db, &state, &run_id).await;
    }
    if let Some(row) = terminal_row {
        tracing::debug!(target: "perf", event = "chapter_audio_execution", run_id,
            status = %row.status, units = row.unit_count, completed = row.completed_units,
            duration_ms = started.elapsed().as_millis() as u64);
        if needs_recovery {
            notify(row);
        }
    }
    drop(updates);
    if let Err(error) = forwarder.await {
        tracing::debug!(%error, run_id, "chapter audio updates stopped");
    }
}

#[cfg(test)]
#[path = "execution/tests/resume.rs"]
pub(super) mod tests;
