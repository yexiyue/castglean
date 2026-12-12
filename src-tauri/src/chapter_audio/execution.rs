//! 章节顺序合成。推理对象不离开引擎专用线程；循环对合成接口泛型，
//! 失败、取消与拼接顺序可在不加载模型的情况下验证。
use super::{
    plan::{SynthesisDevice, UnitConfig},
    store::{self, ChapterAudioState, Finish},
    types::*,
};
use crate::database::entity::chapter_audio_run as run;
use sea_orm::DatabaseConnection;
use std::{
    path::{Path, PathBuf},
    rc::Rc,
};
use talechime::{Engine, ModelOptions, Pcm, PcmStream, SynthesisState};
use tauri::Manager;
use tokio::sync::{Semaphore, watch};

pub(super) mod memory;

/// 单元级收集上限：远高于 120 字符单元的正常时长，仅用于拒绝失控输出。
const MAX_UNIT_SECONDS: u64 = 180;
const MAX_UNIT_SAMPLES: usize = 64 * 1024 * 1024 / size_of::<f32>();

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

pub(super) trait UnitSynth {
    fn needs_load(&self, _config: &UnitConfig) -> bool {
        false
    }

    async fn load(&mut self, _config: UnitConfig) -> Result<(), String> {
        Ok(())
    }

    async fn select_loaded(&mut self, _config: &UnitConfig) -> Result<(), String> {
        Ok(())
    }

    async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String>;
}

async fn cancelled(cancel: &mut watch::Receiver<bool>) {
    if *cancel.borrow() {
        return;
    }
    while cancel.changed().await.is_ok() {
        if *cancel.borrow() {
            break;
        }
    }
}

#[cfg(test)]
struct EngineSynth<'a>(&'a Engine);

#[cfg(windows)]
struct CudaSynth<'a> {
    client: &'a mut crate::engine::cuda::Client,
    cancel: watch::Receiver<bool>,
}

#[cfg(windows)]
impl UnitSynth for CudaSynth<'_> {
    async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
        tokio::select! {
            result = self.client.synthesize(text.to_owned(), voice.to_owned()) =>
                result.map_err(|error| error.to_string()),
            _ = cancelled(&mut self.cancel) => {
                let _ = self.client.terminate().await;
                Err("cancelled".into())
            }
        }
    }
}

#[cfg(test)]
impl UnitSynth for EngineSynth<'_> {
    async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
        synthesize_preset(self.0, text, voice).await
    }
}

async fn synthesize_preset(engine: &Engine, text: &str, voice: &str) -> Result<Pcm, String> {
    let stream = engine
        .synthesize(text.to_owned(), voice, None)
        .await
        .map_err(|e| e.to_string())?;
    collect(stream).await
}

enum LoadedModel {
    Local(Engine),
    #[cfg(windows)]
    Cuda(crate::engine::cuda::Client),
}

// A second CPU model is optional. Preserve headroom for loading and synthesis.
const CPU_CACHE_ADMISSION: u64 = 8 << 30;
const CPU_CACHE_RESERVE: u64 = 4 << 30;

struct ChapterSynth {
    #[cfg(windows)]
    app: tauri::AppHandle,
    registry: talechime::Registry,
    cancel: watch::Receiver<bool>,
    loaded: Option<(UnitConfig, LoadedModel)>,
    standby: Option<(UnitConfig, LoadedModel)>,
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
        #[cfg(windows)] app: tauri::AppHandle,
        cancel: watch::Receiver<bool>,
    ) -> Self {
        Self {
            registry,
            #[cfg(windows)]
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

    async fn close(&mut self) -> Result<(), String> {
        let active = Self::close_model(self.loaded.take()).await;
        let standby = Self::close_model(self.standby.take()).await;
        active.and(standby)
    }

    async fn close_model(model: Option<(UnitConfig, LoadedModel)>) -> Result<(), String> {
        match model {
            Some((_, LoadedModel::Local(mut engine))) => {
                engine.close().await.map_err(|e| e.to_string())
            }
            #[cfg(windows)]
            Some((_, LoadedModel::Cuda(mut client))) => {
                client.terminate().await.map_err(|e| e.to_string())
            }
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

    async fn release_standby_under_pressure(&mut self) -> Result<(), String> {
        if self.standby.is_some() && !self.has_headroom(CPU_CACHE_RESERVE) {
            self.fall_back_to_single("low_reserve");
            Self::close_model(self.standby.take()).await?;
        }
        Ok(())
    }

    async fn open(&mut self, config: &UnitConfig) -> Result<LoadedModel, String> {
        if *self.cancel.borrow() {
            return Err("cancelled".into());
        }
        if UnitConfig::current(&self.registry, &config.backend, &config.model).as_deref()
            != Some(&config.text_semantics)
        {
            return Err("frozen model resources or text processing have changed".into());
        }
        #[cfg(windows)]
        if config.device == SynthesisDevice::Cuda {
            return tokio::select! {
                loaded = crate::engine::cuda::load(&self.app, &config.model) =>
                    loaded.map(LoadedModel::Cuda).map_err(|e| e.to_string()),
                _ = cancelled(&mut self.cancel) => Err("cancelled".into()),
            };
        }
        let mut options = ModelOptions::new(&config.backend, self.registry.root());
        options.model = Some(config.model.clone());
        options.device = match config.device {
            SynthesisDevice::Cpu => talechime::Device::Cpu,
            SynthesisDevice::Metal => talechime::Device::Metal,
            SynthesisDevice::Cuda => return Err("CUDA runtime unavailable".into()),
        };
        #[cfg(test)]
        {
            self.load_count += 1;
        }
        Engine::load(&self.registry, options, |_| {})
            .await
            .map(LoadedModel::Local)
            .map_err(|e| e.to_string())
    }
}

impl UnitSynth for ChapterSynth {
    fn needs_load(&self, config: &UnitConfig) -> bool {
        !self
            .loaded
            .iter()
            .chain(self.standby.iter())
            .any(|(key, _)| key == config)
    }

    async fn select_loaded(&mut self, config: &UnitConfig) -> Result<(), String> {
        if self.standby.as_ref().is_some_and(|(key, _)| key == config) {
            std::mem::swap(&mut self.loaded, &mut self.standby);
            tracing::debug!(event = "chapter_cpu_model_cache_hit", backend = %config.backend, model = %config.model);
        }
        self.release_standby_under_pressure().await
    }

    async fn load(&mut self, config: UnitConfig) -> Result<(), String> {
        self.release_standby_under_pressure().await?;
        Self::close_model(self.standby.take()).await?;
        let cpu_pair = config.device == SynthesisDevice::Cpu
            && self
                .loaded
                .as_ref()
                .is_some_and(|(key, _)| key.device == SynthesisDevice::Cpu);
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

    async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
        match self.loaded.as_mut().map(|(_, model)| model) {
            Some(LoadedModel::Local(engine)) => {
                #[cfg(test)]
                if let Some(seed) = self.benchmark_seed {
                    let options = talechime::SynthesisOptions {
                        seed: talechime::SeedPolicy::Pinned(seed),
                        ..Default::default()
                    };
                    let stream = engine
                        .synthesize_with_options(text.to_owned(), voice, None, options)
                        .await
                        .map_err(|error| error.to_string())?;
                    return collect(stream).await;
                }
                synthesize_preset(engine, text, voice).await
            }
            #[cfg(windows)]
            Some(LoadedModel::Cuda(client)) => {
                CudaSynth {
                    client,
                    cancel: self.cancel.clone(),
                }
                .synthesize(text, voice)
                .await
            }
            None => Err("no model loaded".into()),
        }
    }
}

async fn collect(mut stream: PcmStream) -> Result<Pcm, String> {
    let result = async {
        let mut output: Option<Pcm> = None;
        while let Some(block) = stream.recv().await {
            let block = block.map_err(|e| e.to_string())?;
            let pcm = block.pcm();
            pcm.duration_ms().map_err(|e| e.to_string())?;
            let audio = output.get_or_insert_with(|| Pcm {
                samples: vec![],
                sample_rate: pcm.sample_rate,
                channels: pcm.channels,
            });
            if (audio.sample_rate, audio.channels) != (pcm.sample_rate, pcm.channels) {
                return Err("PCM format changed inside a unit".to_owned());
            }
            let samples = audio.samples.len() + pcm.samples.len();
            if samples > MAX_UNIT_SAMPLES
                || samples as u64
                    > u64::from(pcm.sample_rate) * u64::from(pcm.channels) * MAX_UNIT_SECONDS
            {
                return Err("unit audio exceeds the collection budget".to_owned());
            }
            audio.samples.extend_from_slice(&pcm.samples);
        }
        if stream.state() != SynthesisState::Completed {
            return Err("synthesis did not complete".to_owned());
        }
        output.ok_or_else(|| "model produced no audio".to_owned())
    };
    let outcome = result.await;
    if outcome.is_err() {
        stream.cancel().await;
    }
    outcome
}

fn temporary(path: &Path) -> PathBuf {
    path.with_extension("wav.tmp")
}

/// 完整写入并同步后才以目标名发布，半写文件不获得产物名。
fn write_wav(path: &Path, pcm: &Pcm) -> Result<f64, String> {
    let spec = hound::WavSpec {
        channels: pcm.channels,
        sample_rate: pcm.sample_rate,
        bits_per_sample: 16,
        sample_format: hound::SampleFormat::Int,
    };
    let staged = temporary(path);
    let mut writer = hound::WavWriter::create(&staged, spec).map_err(|e| e.to_string())?;
    for sample in &pcm.samples {
        writer
            .write_sample((sample.clamp(-1.0, 1.0) * i16::MAX as f32) as i16)
            .map_err(|e| e.to_string())?;
    }
    writer.finalize().map_err(|e| e.to_string())?;
    publish(&staged, path)?;
    Ok(pcm.samples.len() as f64 / f64::from(pcm.channels) / f64::from(pcm.sample_rate) * 1000.0)
}

fn publish(staged: &Path, path: &Path) -> Result<(), String> {
    // Windows FlushFileBuffers requires a handle opened for writing.
    std::fs::OpenOptions::new()
        .write(true)
        .open(staged)
        .and_then(|file| file.sync_all())
        .and_then(|()| std::fs::rename(staged, path))
        .map_err(|e| e.to_string())
}

/// 逐单元合成并持久化，返回前写入终态。已完成单元在失败/取消后保留；
/// 续跑时已完成与空白占位单元直接跳过，只补失败/未做的部分。
pub(super) async fn drive<S: UnitSynth>(
    db: &DatabaseConnection,
    state: &ChapterAudioState,
    run_id: &str,
    text: &str,
    synth: &mut S,
    cancel: &mut watch::Receiver<bool>,
    notify: &impl Fn(run::Model),
) -> Result<(), ChapterAudioError> {
    tokio::fs::create_dir_all(state.run_dir(run_id))
        .await
        .map_err(|_| ChapterAudioError::WriteFailed)?;
    let run = store::find(db, run_id).await?;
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
    for unit in store::units(db, run_id).await? {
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
            notify(store::finish(db, run_id, fail(code::SOURCE, None).await).await?);
            return Ok(());
        };
        let Some(config) = UnitConfig::stored(&run, &unit) else {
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
        let needs_load = synth.needs_load(&config);
        let stage = if needs_load { "loading" } else { "generating" };
        let executing = store::begin_unit(db, run_id, index, stage).await?;
        let cancelling = executing.status == "cancelling";
        notify(executing);
        if cancelling {
            continue;
        }
        let selecting = std::time::Instant::now();
        let selected = if needs_load {
            synth.load(config.clone()).await
        } else {
            synth.select_loaded(&config).await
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
            notify(
                store::finish(db, run_id, fail(code::ENGINE, Some(brief(&detail))).await).await?,
            );
            return Ok(());
        }
        if needs_load {
            let executing = store::begin_unit(db, run_id, index, "generating").await?;
            let cancelling = executing.status == "cancelling";
            notify(executing);
            if cancelling {
                continue;
            }
        }
        let unit_started = std::time::Instant::now();
        let result = synth.synthesize(slice, &unit.voice).await;
        let synth_ms = unit_started.elapsed().as_secs_f64() * 1000.0;
        let pcm = match result {
            Ok(pcm) => pcm,
            Err(detail) if detail == "cancelled" && *cancel.borrow() => continue,
            Err(detail) => {
                tracing::error!(
                    event = "unit_failed",
                    run_id,
                    unit = index,
                    error_code = code::SYNTHESIS,
                    duration_ms = unit_started.elapsed().as_millis() as u64,
                );
                notify(
                    store::finish(
                        db,
                        run_id,
                        fail(code::SYNTHESIS, Some(brief(&detail))).await,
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
        let completed = store::complete_unit(db, run_id, &unit.id, Some((&media, duration_ms)))
            .await
            .inspect_err(|error| {
                tracing::error!(
                    event = "unit_persist_failed",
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
        notify(completed);
        if !*cancel.borrow() {
            let first_ms = (first_new_audio && run.completed_units == 0)
                .then(|| wait_ms + started.elapsed().as_secs_f64() * 1000.0);
            first_new_audio = false;
            if let Err(error) = crate::tts_routing::sample(
                db,
                crate::tts_routing::Sample {
                    backend: &config.backend,
                    model: &config.model,
                    revision: &config.text_semantics,
                    device: config.device.as_str(),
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
    // 产物以终局行状态为准（续跑时包含此前已完成的单元）。
    let produced = store::units(db, run_id)
        .await?
        .into_iter()
        .filter(|unit| unit.status == "done")
        .map(|unit| state.unit_path(run_id, u32::try_from(unit.index).unwrap_or_default()))
        .collect::<Vec<_>>();
    if produced.is_empty() {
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
            state.publish_media(&media, path.clone());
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
                    Some(brief(&detail)),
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
            notify(store::finish(&db, &run_id, failed(code::SOURCE, None)).await?);
            return Ok(());
        };
        let Ok(registry) = engine_state.registry() else {
            notify(store::finish(&db, &run_id, failed(code::ENGINE, None)).await?);
            return Ok(());
        };
        let mut synth = ChapterSynth::new(
            registry,
            #[cfg(windows)]
            app.clone(),
            cancel.clone(),
        );
        let driven = drive(
            &db,
            &state,
            &run_id,
            &text,
            &mut synth,
            &mut cancel,
            &notify,
        )
        .await;
        // Keep the gate until the engine or sidecar has finished shutting down.
        if synth.close().await.is_err() {
            tracing::warn!(event = "chapter_engine_close_failed", run_id);
        }
        driven
    }
    .await;
    let mut needs_recovery = false;
    if outcome.is_err() {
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
pub(super) mod tests {
    //! 循环测试：顺序与拼接、单元失败、取消与格式漂移，均不加载模型。
    use super::*;
    use crate::chapter_analysis::ByteRange;
    use crate::chapter_audio::plan::split_range as split_range_pub;
    use crate::chapter_audio::{
        plan::{Plan, PlannedUnit},
        reuse,
    };
    use crate::voice_binding::BindingTarget;
    use sea_orm::{ConnectionTrait, DbBackend, Statement};
    use std::cell::RefCell;

    const TEXT: &str = "第一句[Hello]。\n\n第二句。第三句。";
    /// 单元文本（空白单元不合成）与各自声音。
    const UNITS: [(&str, &str); 4] = [
        ("第一句[Hello]。", "zf_001"),
        ("\n\n", "zf_001"),
        ("第二句。", "zm_009"),
        ("第三句。", "zf_001"),
    ];

    /// Exercise the actual engine and output path with a plan built from a project.
    pub(crate) async fn exercise_real_plan(
        db: &DatabaseConnection,
        root: &Path,
        engine_state: &crate::engine::EngineState,
        text: &str,
        plan: Plan,
    ) -> anyhow::Result<()> {
        talechime::run_local(async {
            let state = ChapterAudioState::new(root.join("integrated-audio"));
            store::insert(
                db,
                "integrated-run",
                "project",
                "chapter",
                &plan,
                store::SourceCheck::Current,
            )
            .await?;
            let registry = engine_state.registry()?;
            let mut options = talechime::ModelOptions::new("kokoro", root.join("engine-data"));
            options.model = Some("1.1-zh-g2pw".into());
            options.device = talechime::Device::Cpu;
            let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
            let (_cancel, mut receiver) = watch::channel(false);
            drive(
                db,
                &state,
                "integrated-run",
                text,
                &mut EngineSynth(&engine),
                &mut receiver,
                &|_| {},
            )
            .await?;
            engine.close().await?;
            let run = store::find(db, "integrated-run").await?;
            anyhow::ensure!(
                run.status == "succeeded",
                "real synthesis did not succeed: {}",
                run.status
            );
            let rows = store::units(db, "integrated-run").await?;
            let after = rows
                .iter()
                .find(|unit| unit.status == "done")
                .expect("a playable unit")
                .index as u32;
            super::super::arrangement::edit(
                db,
                "project",
                "integrated-run",
                0,
                &uuid::Uuid::new_v4().to_string(),
                super::super::arrangement::ChapterPauseEdit::Set {
                    after_index: after,
                    duration_ms: 750,
                },
            )
            .await?;
            let playback =
                super::super::playback::prepare(db, &state, "project", "integrated-run", 0, false)
                    .await?;
            anyhow::ensure!(
                playback.gap_index.is_none()
                    && playback
                        .entries
                        .iter()
                        .any(|entry| entry.pause_after == Some(after)),
                "pause playback plan incomplete"
            );
            let inputs: Vec<_> = playback
                .entries
                .iter()
                .map(|entry| state.media_path(&entry.media_id).expect("playable media"))
                .collect();
            let target = root.join("integrated-export.wav");
            let duration = super::super::export::write(
                &inputs,
                &target,
                None,
                &std::sync::atomic::AtomicBool::new(false),
                |_, _| {},
            )?;
            anyhow::ensure!(
                (duration - run.final_duration_ms.expect("final duration") - 750.0).abs() < 2.0,
                "incorrect exported duration"
            );
            let mut output = hound::WavReader::open(target)?;
            anyhow::ensure!(
                output.spec().sample_rate == 24000,
                "unexpected audio format"
            );
            let peak = output.samples::<i16>().try_fold(0u16, |peak, sample| {
                sample.map(|sample| peak.max(sample.unsigned_abs()))
            })?;
            anyhow::ensure!(peak > 1000, "export is silent");
            Ok(())
        })
        .await
    }

    #[derive(Default)]
    struct Fake {
        calls: Vec<(String, String)>,
        fail_at: Option<usize>,
        drift_at: Option<usize>,
        cancel_at: Option<(usize, watch::Sender<bool>)>,
    }

    impl UnitSynth for Fake {
        async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
            let call = self.calls.len();
            self.calls.push((text.to_owned(), voice.to_owned()));
            if let Some((at, cancel)) = &self.cancel_at
                && *at == call
            {
                cancel.send_replace(true);
            }
            if self.fail_at == Some(call) {
                return Err("backend exploded with private detail".into());
            }
            Ok(Pcm {
                // 每次调用用不同幅值，拼接顺序可从样本直接核对。
                samples: vec![(call as f32 + 1.0) / 10.0; 240],
                sample_rate: if self.drift_at == Some(call) {
                    16000
                } else {
                    24000
                },
                channels: 1,
            })
        }
    }

    struct Fixture {
        _root: tempfile::TempDir,
        db: DatabaseConnection,
        state: ChapterAudioState,
        seen: RefCell<Vec<run::Model>>,
    }

    async fn fixture() -> Fixture {
        let root = tempfile::tempdir().unwrap();
        let db = crate::database::open(&root.path().join("test.sqlite3"))
            .await
            .unwrap();
        let chapter = format!(
            "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, {}, 0, 0, '[]')",
            TEXT.len()
        );
        for sql in [
            "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
            "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
            &chapter,
            "INSERT INTO analysis_versions VALUES ('v1','p','c',NULL,'{}','1')",
            "INSERT INTO analysis_states VALUES ('c','p','v1',1,0,NULL)",
            r#"INSERT INTO voice_bindings VALUES ('b1','p','narrator','',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#,
            r#"INSERT INTO voice_bindings VALUES ('b2','p','character','x',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zm_009"},"origin":null,"updatedAt":"1"}')"#,
            r#"INSERT INTO voice_bindings VALUES ('b3','p','character','y',1,'{"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":"zf_001"},"origin":null,"updatedAt":"1"}')"#,
        ] {
            db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
                .await
                .unwrap();
        }
        let plan = fixture_plan();
        store::insert(&db, "r1", "p", "c", &plan, store::SourceCheck::Fixture)
            .await
            .unwrap();
        let state = ChapterAudioState::new(root.path().join("chapter-audio"));
        Fixture {
            _root: root,
            db,
            state,
            seen: RefCell::new(vec![]),
        }
    }

    impl Fixture {
        async fn drive(&self, fake: &mut Fake, cancel: &mut watch::Receiver<bool>) {
            drive(&self.db, &self.state, "r1", TEXT, fake, cancel, &|row| {
                self.seen.borrow_mut().push(row)
            })
            .await
            .unwrap();
        }
        async fn run(&self) -> run::Model {
            store::find(&self.db, "r1").await.unwrap()
        }
        async fn statuses(&self) -> Vec<String> {
            store::units(&self.db, "r1")
                .await
                .unwrap()
                .into_iter()
                .map(|u| u.status)
                .collect()
        }
        fn assert_monotonic(&self) {
            let seen = self.seen.borrow();
            assert!(
                seen.windows(2)
                    .all(|w| w[0].completed_units <= w[1].completed_units),
                "progress never moves backwards"
            );
        }
    }

    fn fixture_plan() -> Plan {
        let mut start = 0u32;
        let units = UNITS
            .iter()
            .enumerate()
            .map(|(i, (text, voice))| {
                let range = ByteRange {
                    start,
                    end: start + text.len() as u32,
                };
                start = range.end;
                PlannedUnit {
                    segment_id: format!("s{i}"),
                    range,
                    line: 0,
                    target: (match i {
                        2 => BindingTarget::Character {
                            character_id: "x".into(),
                        },
                        3 => BindingTarget::Character {
                            character_id: "y".into(),
                        },
                        _ => BindingTarget::Narrator,
                    })
                    .into(),
                    voice: (*voice).into(),
                    config: UnitConfig::fixture(),
                    empty: text.trim().is_empty(),
                }
            })
            .collect();
        Plan {
            version_id: Some("v1".into()),
            source_id: "s".into(),
            source_sha256: "sha".into(),
            units,
        }
    }

    fn idle() -> (watch::Sender<bool>, watch::Receiver<bool>) {
        watch::channel(false)
    }

    #[tokio::test]
    async fn model_load_failure_is_located_and_resume_keeps_the_completed_model() {
        struct Switching {
            loaded: Option<UnitConfig>,
            loads: Vec<String>,
            fail_moss: bool,
            fake: Fake,
        }

        impl UnitSynth for Switching {
            fn needs_load(&self, config: &UnitConfig) -> bool {
                self.loaded.as_ref() != Some(config)
            }

            async fn load(&mut self, config: UnitConfig) -> Result<(), String> {
                self.loads.push(config.model.clone());
                if self.fail_moss && config.backend == "moss" {
                    return Err("test model load failed".into());
                }
                self.loaded = Some(config);
                Ok(())
            }

            async fn synthesize(&mut self, text: &str, voice: &str) -> Result<Pcm, String> {
                self.fake.synthesize(text, voice).await
            }
        }

        let fx = fixture().await;
        let mut mixed = fixture_plan();
        let moss = &mut mixed.units[2].config;
        moss.backend = "moss".into();
        moss.model = "nano-candle".into();

        store::finish(
            &fx.db,
            "r1",
            terminal(ChapterAudioStatus::Cancelled, None, None, None),
        )
        .await
        .unwrap();
        store::insert(
            &fx.db,
            "mixed",
            "p",
            "c",
            &mixed,
            store::SourceCheck::Fixture,
        )
        .await
        .unwrap();
        let mut synth = Switching {
            loaded: None,
            loads: vec![],
            fail_moss: true,
            fake: Fake::default(),
        };
        let (_signal, mut cancel) = idle();
        drive(
            &fx.db,
            &fx.state,
            "mixed",
            TEXT,
            &mut synth,
            &mut cancel,
            &|row| {
                fx.seen.borrow_mut().push(row);
            },
        )
        .await
        .unwrap();
        let failed = store::find(&fx.db, "mixed").await.unwrap();
        assert_eq!(failed.failed_index, Some(2));
        assert_eq!(failed.error.as_deref(), Some(code::ENGINE));
        assert!(
            fx.seen
                .borrow()
                .iter()
                .any(|row| row.stage == "loading" && row.current_index == Some(2))
        );
        let units = store::units(&fx.db, "mixed").await.unwrap();
        assert_eq!(units[0].status, "done");
        let mut changed = mixed.clone();
        changed.units[2].config.text_semantics = "changed-resource".into();
        assert!(!reuse::resumable(&failed, &changed, &units));
        assert!(reuse::resumable(&failed, &mixed, &units));

        store::resume(&fx.db, "mixed", store::SourceCheck::Fixture)
            .await
            .unwrap();
        let mut synth = Switching {
            loaded: None,
            loads: vec![],
            fail_moss: false,
            fake: Fake::default(),
        };
        drive(
            &fx.db,
            &fx.state,
            "mixed",
            TEXT,
            &mut synth,
            &mut cancel,
            &|_| {},
        )
        .await
        .unwrap();
        assert_eq!(synth.loads, ["nano-candle", "1.1-zh-g2pw"]);
        assert_eq!(
            synth
                .fake
                .calls
                .iter()
                .map(|call| call.0.as_str())
                .collect::<Vec<_>>(),
            ["第二句。", "第三句。"]
        );
        assert_eq!(
            store::units(&fx.db, "mixed").await.unwrap()[0].media_id,
            units[0].media_id
        );
        assert_eq!(
            store::find(&fx.db, "mixed").await.unwrap().status,
            "succeeded"
        );
    }

    #[tokio::test]
    async fn generates_units_in_order_and_concatenates_the_chapter() {
        let fx = fixture().await;
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;

        // 只合成非空单元，文本与声音按正文顺序、不遗漏不重复。
        let spoken: Vec<_> = UNITS.iter().filter(|(t, _)| !t.trim().is_empty()).collect();
        assert_eq!(fake.calls.len(), spoken.len());
        for ((text, voice), expected) in fake.calls.iter().zip(&spoken) {
            assert_eq!((text.as_str(), voice.as_str()), **expected);
        }
        let run = fx.run().await;
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.completed_units, 4);
        assert_eq!(run.failed_index, None);
        assert_eq!(fx.statuses().await, ["done", "empty", "done", "done"]);
        assert_eq!(run.final_duration_ms, Some(30.0));
        let media = run.final_media_id.unwrap();
        let path = fx
            .state
            .media_path(&media)
            .expect("final audio is published");

        let mut reader = hound::WavReader::open(path).unwrap();
        assert_eq!(reader.spec().sample_rate, 24000);
        let samples: Vec<i16> = reader.samples::<i16>().map(Result::unwrap).collect();
        assert_eq!(samples.len(), 240 * 3);
        for (call, chunk) in samples.chunks(240).enumerate() {
            let expected = ((call as f32 + 1.0) / 10.0 * i16::MAX as f32) as i16;
            assert!(chunk.iter().all(|s| *s == expected), "unit {call} in order");
        }
        fx.assert_monotonic();
        let stages: Vec<_> = fx.seen.borrow().iter().map(|r| r.stage.clone()).collect();
        assert!(stages.contains(&"generating".to_owned()));
        assert!(stages.contains(&"concatenating".to_owned()));
        assert_eq!(stages.last().unwrap(), "finished");
    }

    #[tokio::test]
    async fn a_failed_unit_commit_never_logs_completion() {
        let fx = fixture().await;
        fx.db
            .execute_unprepared(
                "CREATE TRIGGER deny_unit_commit BEFORE UPDATE OF status ON chapter_audio_units
             WHEN NEW.status = 'done' BEGIN SELECT RAISE(ABORT, 'unit commit denied'); END",
            )
            .await
            .unwrap();
        let (_guard, logs) = crate::logging::capture();
        let (_sender, mut cancel) = idle();
        let error = drive(
            &fx.db,
            &fx.state,
            "r1",
            TEXT,
            &mut Fake::default(),
            &mut cancel,
            &|_| {},
        )
        .await
        .unwrap_err();

        assert_eq!(error, ChapterAudioError::WriteFailed);
        assert_eq!(fx.run().await.completed_units, 0);
        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert!(output.contains("unit_persist_failed"));
        assert!(!output.contains("unit_completed"));
        assert!(!output.contains("unit commit denied"));
    }

    #[tokio::test]
    async fn passes_original_special_characters_to_backend() {
        let fx = fixture().await;
        let text = TEXT.replace("[Hello]", "['🙂]");
        assert_eq!(text.len(), TEXT.len());
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        drive(
            &fx.db,
            &fx.state,
            "r1",
            &text,
            &mut fake,
            &mut receiver,
            &|_| {},
        )
        .await
        .unwrap();
        assert_eq!(fake.calls[0].0, "第一句['🙂]。");
    }

    #[tokio::test]
    async fn unit_failure_stops_reports_position_and_keeps_completed_audio() {
        let fx = fixture().await;
        let mut fake = Fake {
            fail_at: Some(1),
            ..Default::default()
        };
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;

        assert_eq!(fake.calls.len(), 2, "later units are not attempted");
        let run = fx.run().await;
        assert_eq!(run.status, "failed");
        assert_eq!(run.failed_index, Some(2));
        assert_eq!(
            run.error.as_deref(),
            Some(code::SYNTHESIS),
            "backend detail is not persisted as the user-facing error"
        );
        assert_eq!(run.completed_units, 2);
        assert_eq!(fx.statuses().await, ["done", "empty", "failed", "pending"]);
        assert!(
            run.final_media_id.is_none(),
            "partial runs are not a chapter"
        );
        assert!(!fx.state.final_path("r1").exists());
        assert!(
            fx.state.unit_path("r1", 0).is_file(),
            "completed audio stays"
        );
        fx.assert_monotonic();
    }

    #[tokio::test]
    async fn cancellation_keeps_completed_units_and_never_reports_success() {
        let fx = fixture().await;
        let (cancel, mut receiver) = idle();
        let mut fake = Fake {
            cancel_at: Some((1, cancel)),
            ..Default::default()
        };
        fx.drive(&mut fake, &mut receiver).await;

        let run = fx.run().await;
        assert_eq!(run.status, "cancelled");
        assert_eq!(run.completed_units, 3);
        assert_eq!(run.failed_index, None, "cancellation is not a unit failure");
        assert_eq!(fx.statuses().await, ["done", "empty", "done", "pending"]);
        assert!(fx.state.unit_path("r1", 2).is_file());
        assert!(run.final_media_id.is_none());
        assert!(fx.state.unit_path("r1", 0).is_file());
    }

    #[tokio::test]
    async fn cancellation_before_start_synthesizes_nothing() {
        let fx = fixture().await;
        let (cancel, mut receiver) = idle();
        cancel.send_replace(true);
        let mut fake = Fake::default();
        fx.drive(&mut fake, &mut receiver).await;
        assert!(fake.calls.is_empty());
        assert_eq!(fx.run().await.status, "cancelled");
        assert_eq!(
            fx.run().await.completed_units,
            0,
            "future whitespace is not completed"
        );
    }

    #[tokio::test]
    async fn failure_before_whitespace_does_not_count_future_units() {
        let fx = fixture().await;
        let mut fake = Fake {
            fail_at: Some(0),
            ..Default::default()
        };
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        assert_eq!(fx.run().await.completed_units, 0);
        assert_eq!(
            fx.statuses().await,
            ["failed", "empty", "pending", "pending"]
        );
    }

    #[tokio::test]
    async fn different_unit_formats_are_combined_without_rewriting_unit_media() {
        let fx = fixture().await;
        let mut fake = Fake {
            drift_at: Some(1),
            ..Default::default()
        };
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        let run = fx.run().await;
        assert_eq!(run.status, "succeeded");
        let combined = fx
            .state
            .media_path(run.final_media_id.as_deref().unwrap())
            .unwrap();
        assert_eq!(
            hound::WavReader::open(combined).unwrap().spec().sample_rate,
            48_000
        );
        let drifted = hound::WavReader::open(fx.state.unit_path("r1", 2)).unwrap();
        assert_ne!(drifted.spec().sample_rate, 48_000);
    }

    #[tokio::test]
    async fn unit_range_off_a_character_boundary_fails_that_unit_without_synthesis() {
        let fx = fixture().await;
        // 把第三个单元的起点挪进一个汉字内部：不得切出损坏文本去合成。
        fx.db
            .execute_raw(Statement::from_string(
                DbBackend::Sqlite,
                "UPDATE chapter_audio_units SET range_start = range_start + 1 WHERE \"index\" = 2",
            ))
            .await
            .unwrap();
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        assert_eq!(fake.calls.len(), 1, "only the first valid unit was spoken");
        let run = fx.run().await;
        assert_eq!(run.status, "failed");
        assert_eq!(run.error.as_deref(), Some(code::SOURCE));
        assert_eq!(run.failed_index, Some(2));
        assert!(run.final_media_id.is_none());
    }

    #[tokio::test]
    async fn chapter_without_speakable_text_fails_instead_of_publishing_silence() {
        let fx = fixture().await;
        // 把全部单元改为空白：没有任何音频产出时不得报告整章成功。
        fx.db
            .execute_raw(Statement::from_string(
                DbBackend::Sqlite,
                "UPDATE chapter_audio_units SET status = 'empty'",
            ))
            .await
            .unwrap();
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        assert!(fake.calls.is_empty());
        let run = fx.run().await;
        assert_eq!(run.status, "failed");
        assert_eq!(run.error.as_deref(), Some(code::NO_AUDIO));
        assert!(run.final_media_id.is_none());
        assert!(!fx.state.final_path("r1").exists());
    }

    #[test]
    fn staged_audio_is_published_only_after_a_complete_write() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("unit-0000.wav");
        let pcm = Pcm {
            samples: vec![0.5; 2400],
            sample_rate: 24000,
            channels: 1,
        };
        assert_eq!(write_wav(&path, &pcm).unwrap(), 100.0);
        assert!(path.is_file());
        assert!(!temporary(&path).exists(), "no staged file is left behind");
        // 目标目录不存在时写入失败，且不产生目标文件。
        let missing = root.path().join("missing/unit.wav");
        assert!(write_wav(&missing, &pcm).is_err());
        assert!(!missing.exists());
    }

    #[tokio::test]
    async fn resume_only_synthesizes_unsettled_units_and_keeps_audio() {
        let fx = fixture().await;
        let mut failing = Fake {
            fail_at: Some(2),
            ..Default::default()
        };
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut failing, &mut receiver).await;
        let run = fx.run().await;
        assert_eq!(run.status, "failed");
        assert_eq!(run.completed_units, 3, "empty + two spoken units settled");

        // 续跑：只允许失败/未做的单元再次进入引擎。
        let row = store::resume(&fx.db, "r1", store::SourceCheck::Fixture)
            .await
            .unwrap();
        assert_eq!(row.status, "queued");
        assert_eq!(row.completed_units, 2, "counting restarts from kept audio");
        let first = std::fs::read(fx.state.unit_path("r1", 0)).unwrap();
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;

        assert_eq!(fake.calls.len(), 1, "only the failed unit runs again");
        let run = fx.run().await;
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.completed_units, 4, "exact settled count at terminal");
        assert_eq!(run.failed_index, None);
        assert_eq!(
            std::fs::read(fx.state.unit_path("r1", 0)).unwrap(),
            first,
            "kept unit audio is not regenerated"
        );
        let statuses = fx.statuses().await;
        assert_eq!(statuses.iter().filter(|s| *s == "done").count(), 3);
    }

    #[tokio::test]
    async fn derived_runs_synthesize_only_changed_units_and_adopt_on_success() {
        use crate::database::entity::chapter_audio_unit as unit;
        let fx = fixture().await;
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        let base = fx.run().await;
        assert_eq!(base.adoption, "adopted");
        let first_final = std::fs::read(fx.state.final_path("r1")).unwrap();

        // 第 3 个单元换声：计划已变化，不能续跑原任务；派生后只有它进入引擎。
        let mut plan = fixture_plan();
        plan.units[3].voice = "zm_009".into();
        fx.db
        .execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = replace(content, 'zf_001', 'zm_009') WHERE id = 'b3'",
        ))
        .await
        .unwrap();
        let base_units = store::units(&fx.db, "r1").await.unwrap();
        assert!(!reuse::resumable(&base, &plan, &base_units));
        let scope = reuse::redo_scope(&base, &base_units, &plan, |row: &unit::Model| {
            row.media_id
                .as_deref()
                .and_then(|id| fx.state.media_path(id))
                .is_some()
        });
        assert_eq!(scope.redo_indexes(), vec![3]);
        store::derive(
            &fx.db,
            &fx.state,
            store::Derivation {
                run_id: "r2",
                project_id: "p",
                chapter_id: "c",
                plan: &plan,
                parent: &base,
                kind: ChapterAudioKind::Redo,
                source_check: store::SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        let mut fake = Fake::default();
        drive(
            &fx.db,
            &fx.state,
            "r2",
            TEXT,
            &mut fake,
            &mut receiver,
            &|_| {},
        )
        .await
        .unwrap();
        assert_eq!(
            fake.calls,
            vec![("第三句。".to_owned(), "zm_009".to_owned())],
            "only the changed unit reaches the engine"
        );
        let done = store::find(&fx.db, "r2").await.unwrap();
        assert_eq!(done.status, "succeeded");
        assert_eq!(done.adoption, "adopted");
        assert_eq!(
            store::find(&fx.db, "r1").await.unwrap().adoption,
            "none",
            "the previous version yields"
        );
        assert_eq!(
            std::fs::read(fx.state.final_path("r1")).unwrap(),
            first_final,
            "the previous version is untouched"
        );
        for index in [0u32, 2] {
            assert_eq!(
                std::fs::read(fx.state.unit_path("r2", index)).unwrap(),
                std::fs::read(fx.state.unit_path("r1", index)).unwrap(),
                "inherited unit {index} keeps its audio"
            );
        }
        // 整章拼接按正文顺序：沿用单元保持原幅值，只有第 3 个单元是新合成的。
        let mut reader = hound::WavReader::open(fx.state.final_path("r2")).unwrap();
        let samples: Vec<i16> = reader.samples::<i16>().map(|s| s.unwrap()).collect();
        assert_eq!(samples.len(), 720);
        for (offset, expected) in [(100, 3276), (340, 6553), (580, 3276)] {
            assert_eq!(samples[offset], expected, "sample {offset}");
        }
    }

    #[tokio::test]
    async fn retakes_finish_pending_until_the_user_decides() {
        let fx = fixture().await;
        let mut fake = Fake::default();
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        let base = fx.run().await;
        let units = store::units(&fx.db, "r1").await.unwrap();
        let scope = reuse::retake_scope(&units, &[3]).unwrap();
        store::derive(
            &fx.db,
            &fx.state,
            store::Derivation {
                run_id: "r2",
                project_id: "p",
                chapter_id: "c",
                plan: &fixture_plan(),
                parent: &base,
                kind: ChapterAudioKind::Retake,
                source_check: store::SourceCheck::Fixture,
            },
            &scope,
        )
        .await
        .unwrap();
        let mut fake = Fake::default();
        drive(
            &fx.db,
            &fx.state,
            "r2",
            TEXT,
            &mut fake,
            &mut receiver,
            &|_| {},
        )
        .await
        .unwrap();
        assert_eq!(
            fake.calls.len(),
            1,
            "only the retaken unit reaches the engine"
        );
        let take = store::find(&fx.db, "r2").await.unwrap();
        assert_eq!(take.status, "succeeded");
        assert_eq!(take.adoption, "pending");
        assert_eq!(
            store::find(&fx.db, "r1").await.unwrap().adoption,
            "adopted",
            "the current version keeps its place until the user decides"
        );
    }

    #[tokio::test]
    async fn resume_refuses_when_frozen_inputs_changed() {
        let fx = fixture().await;
        let mut fake = Fake {
            fail_at: Some(2),
            ..Default::default()
        };
        let (_cancel, mut receiver) = idle();
        fx.drive(&mut fake, &mut receiver).await;
        let run = fx.run().await;
        assert_eq!(run.status, "failed");

        let current = super::store::find(&fx.db, "r1").await.unwrap();
        let units = super::store::units(&fx.db, "r1").await.unwrap();
        // 与执行时的计划一致：从行重建的计划指纹应当匹配。
        let mut rebuilt = fixture_plan();
        assert!(reuse::resumable(&current, &rebuilt, &units));
        for device in [SynthesisDevice::Cuda, SynthesisDevice::Metal] {
            rebuilt.units[0].config.device = device;
            assert!(!reuse::resumable(&current, &rebuilt, &units));
        }
        rebuilt.units[0].config.device = SynthesisDevice::parse(&current.device).unwrap();
        assert!(reuse::resumable(&current, &rebuilt, &units));
        // Missing or corrupt modern configs cannot fall back to run columns.
        assert!(current.models.is_some());
        let positional = serde_json::to_string(&(
            &current.backend,
            &current.model,
            &current.device,
            &current.text_semantics,
        ))
        .unwrap();
        for missing in [None, Some("invalid".into()), Some(positional)] {
            let mut damaged = units.clone();
            damaged[0].config = missing;
            assert!(!reuse::resumable(&current, &rebuilt, &damaged));
            assert!(
                reuse::redo_scope(&current, &damaged, &rebuilt, |_| true)
                    .redo_indexes()
                    .contains(&0)
            );
        }
        let mut legacy = current.clone();
        legacy.models = None;
        let mut old_units = units.clone();
        for unit in &mut old_units {
            unit.config = None;
        }
        assert!(reuse::resumable(&legacy, &rebuilt, &old_units));
        for semantics in ["backend-owned-text-v1", "future-version"] {
            legacy.text_semantics = semantics.into();
            assert!(!reuse::resumable(&legacy, &rebuilt, &old_units));
        }
        rebuilt.units[0].config.text_semantics = "new-model:test-text".into();
        assert!(!reuse::resumable(&current, &rebuilt, &units));
        rebuilt.units[0].config.text_semantics = "test-model:new-text".into();
        assert!(!reuse::resumable(&current, &rebuilt, &units));
        rebuilt.units[0].config.text_semantics = current.text_semantics.clone();
        // 任何指纹成分变化都拒绝续跑：版本、模型、单元音色、单元范围。
        rebuilt.version_id = Some("v2".into());
        assert!(!reuse::resumable(&current, &rebuilt, &units));
        let mut rebuilt = fixture_plan();
        rebuilt.units[0].config.model = "other-model".into();
        assert!(!reuse::resumable(&current, &rebuilt, &units));
        let mut rebuilt = fixture_plan();
        rebuilt.units[3].voice = "zm_010".into();
        assert!(!reuse::resumable(&current, &rebuilt, &units));
        let mut rebuilt = fixture_plan();
        rebuilt.units[3].range.end -= 1;
        assert!(!reuse::resumable(&current, &rebuilt, &units));
    }

    /// 真实整章验收（显式、需要就绪权重）：自撰公开样文，多音色按正文顺序合成，
    /// 走完整 `drive` 循环与产物发布。与 `cached_nano_synthesis` 同一显式类别。
    #[tokio::test(flavor = "current_thread")]
    #[ignore = "explicit real synthesis using prepared weights only"]
    async fn real_kokoro_generates_a_multi_voice_chapter_in_order() -> anyhow::Result<()> {
        let hub_cache = std::env::var_os("CASTGLEAN_HUB_CACHE").expect("set CASTGLEAN_HUB_CACHE");
        talechime::run_local(async {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("engine-data");
        let registry = talechime::Registry::with_storage_paths(
            root.clone(),
            dir.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::path::PathBuf::from(hub_cache),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        anyhow::ensure!(
            registry.resource_status("kokoro", Some("1.1-zh-g2pw")).await?
                == talechime::ResourceStatus::Ready,
            "prepare Kokoro 1.1-zh-g2pw resources first"
        );

        // 自撰公开样文：旁白 + 两个角色，含触发切分的长段。
        let pieces: &[(&str, &str)] = &[
            ("第一章 渡口\n\n", "zf_001"),
            ("傍晚的渡口起了风，河面上一层一层的浪推着旧木船轻轻摇晃。\n\n", "zf_001"),
            ("沈青把斗笠往下压了压，望向奔驰S600和Apple，问道：", "zf_001"),
            ("“周叔，今晚还能过河吗？”\n\n", "zf_003"),
            ("老周蹲在船头收缆绳，头也不抬地说：", "zf_001"),
            ("“过不了，上游下了大雨，水还要涨。”\n\n", "zm_009"),
            (
                "沈青望着对岸渐渐亮起来的灯火，心里有些着急。她这一趟是替师父送一封信，\
                 信封用蜡封得严严实实，压在包袱最底下。临行前师父只交代了一句话，\
                 说这封信必须在三日之内送到对岸的药铺掌柜手里，迟一日便可能误了大事。\
                 她一路不敢耽搁，翻过两座山，走了整整一天半，鞋底都磨薄了一层，\
                 却没想到最后被一条河拦住了去路。河水比她来时宽了不止一倍，\
                 浑黄的浪头卷着断枝和草叶，一下一下拍在石阶上，溅起的水花打湿了她的裤脚。\n\n",
                "zf_001",
            ),
            ("“那明天呢？”", "zf_003"),
            ("沈青又问。\n\n", "zf_001"),
            // 2026-11-11 真实失败形态：单元内部全角缩进 + CRLF + 单引号，
            // 规范化前 Kokoro 前端直接拒绝；混入正文验证修复覆盖真实模式。
            (
                "\u{3000}\u{3000}沈青心道：‘水势若是退了，这信便送得成。’ \r\n\
                 \u{3000}\u{3000}她又望了望河面，暗暗添了一句：‘可别误了三日之期。’\n\n",
                "zf_001",
            ),
            ("老周终于站起身，拍了拍手上的泥，说：", "zf_001"),
            ("“明天一早看水势。你要是不嫌弃，今晚就在我那间棚子里歇一宿。”", "zm_009"),
        ];
        let text: String = pieces.iter().map(|(piece, _)| *piece).collect();
        let mut units = Vec::new();
        let mut cursor = 0u32;
        for (index, (piece, voice)) in pieces.iter().enumerate() {
            let range = ByteRange {
                start: cursor,
                end: cursor + piece.len() as u32,
            };
            cursor = range.end;
            for unit in split_range_pub(&text, range.clone()) {
                let empty = text[unit.start as usize..unit.end as usize].trim().is_empty();
                units.push(PlannedUnit {
                    segment_id: format!("seg-{index}"),
                    range: unit,
                    line: 0,
                    target: (if *voice == "zf_003" {
                        BindingTarget::Character {
                            character_id: "c-shenqing".into(),
                        }
                    } else if *voice == "zm_009" {
                        BindingTarget::Character {
                            character_id: "c-laozhou".into(),
                        }
                    } else {
                        BindingTarget::Narrator
                    }).into(),
                    voice: (*voice).to_owned(),
                    config: UnitConfig::fixture(),
                    empty,
                });
            }
        }
        assert_eq!(cursor as usize, text.len());
        let unit_count = units.len();
        assert!(unit_count > pieces.len(), "long pieces must split: {unit_count}");

        let db = crate::database::open(&dir.path().join("real.sqlite3")).await?;
        for sql in [
            "INSERT INTO projects VALUES ('p', 'Title', '', 1, 'importing', '1', '1')",
            "INSERT INTO sources VALUES ('s', 'p', 0, 'novel.txt', 'utf-8', 'raw', 'raw', 1, 'sha', 'sha', 1)",
            "INSERT INTO chapters VALUES ('c', 'p', 's', NULL, '第一章', 0, 40, 0, 0, '[]')",
        ] {
            db.execute_raw(Statement::from_string(DbBackend::Sqlite, sql))
                .await?;
        }
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, format!("UPDATE chapters SET end = {} WHERE id = 'c'", text.len()))).await?;
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, "INSERT INTO analysis_versions VALUES ('v-real','p','c',NULL,'{}','1')")).await?;
        db.execute_raw(Statement::from_string(DbBackend::Sqlite, "INSERT INTO analysis_states VALUES ('c','p','v-real',1,0,NULL)")).await?;
        for (id, kind, character, voice) in [("b0", "narrator", "", "zf_001"), ("b1", "character", "c-shenqing", "zf_003"), ("b2", "character", "c-laozhou", "zm_009")] {
            let content = serde_json::json!({"formatVersion":1,"voice":{"kind":"preset","backend":"kokoro","model":"1.1-zh-g2pw","voice":voice},"origin":null,"updatedAt":"1"});
            db.execute_raw(Statement::from_sql_and_values(DbBackend::Sqlite, "INSERT INTO voice_bindings VALUES (?, 'p', ?, ?, 1, ?)", [id.into(), kind.into(), character.into(), content.to_string().into()])).await?;
        }
        let plan = Plan {
            version_id: Some("v-real".into()),
            source_id: "s".into(),
            source_sha256: "sha".into(),
            units,
        };
        store::insert(&db, "r-real", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        let state = ChapterAudioState::new(dir.path().join("audio"));

        let mut options = talechime::ModelOptions::new("kokoro", &root);
        options.model = Some("1.1-zh-g2pw".into());
        options.device = talechime::Device::Cpu;
        let started = std::time::Instant::now();
        let mut engine = talechime::Engine::load(&registry, options, |_| {}).await?;
        let loading = started.elapsed();
        let (cancel, mut receiver) = watch::channel(false);
        let seen = RefCell::new(Vec::new());
        drive(
            &db,
            &state,
            "r-real",
            &text,
            &mut EngineSynth(&engine),
            &mut receiver,
            &|row| seen.borrow_mut().push(row),
        )
        .await?;
        let synthesizing = started.elapsed() - loading;
        engine.close().await?;

        let run = store::find(&db, "r-real").await?;
        assert_eq!(run.status, "succeeded");
        assert_eq!(run.completed_units as usize, unit_count);
        assert_eq!(run.failed_index, None);
        let rows = store::units(&db, "r-real").await?;
        let mut coverage = 0u32;
        let mut total_ms = 0.0;
        for (index, row) in rows.iter().enumerate() {
            assert_eq!(row.index as usize, index);
            coverage += (row.range_end - row.range_start) as u32;
            if row.status == "done" {
                let media = row.media_id.as_ref().expect("done units publish media");
                let path = state.media_path(media).expect("media resolves to a file");
                let mut reader = hound::WavReader::open(&path)?;
                let spec = reader.spec();
                assert_eq!(
                    (spec.sample_rate, spec.channels, spec.bits_per_sample),
                    (24000, 1, 16)
                );
                // 时长不代表有声：每个单元必须含真实信号，而不是静音占位。
                let peak = reader
                    .samples::<i16>()
                    .map(|sample| sample.map(i16::unsigned_abs))
                    .try_fold(0u16, |peak, sample| sample.map(|value| peak.max(value)))?;
                assert!(peak > 1000, "unit {index} is near silent: peak {peak}");
                total_ms += row.duration_ms.unwrap();
            }
        }
        assert_eq!(coverage as usize, text.len(), "units cover the chapter exactly");
        let final_ms = run.final_duration_ms.expect("final duration recorded");
        assert!(
            (final_ms - total_ms).abs() < 2.0,
            "final duration matches unit sum: {final_ms} vs {total_ms}"
        );
        let final_media = run.final_media_id.unwrap();
        let final_path = state.media_path(&final_media).unwrap();
        assert_eq!(hound::WavReader::open(&final_path)?.spec().sample_rate, 24000);
        let pause_after = rows.iter().find(|unit| unit.status == "done").unwrap().index as u32;
        let arrangement = crate::chapter_audio::arrangement::edit(&db, "p", "r-real", 0, &uuid::Uuid::new_v4().to_string(), crate::chapter_audio::arrangement::ChapterPauseEdit::Set { after_index: pause_after, duration_ms: 750 }).await?;
        assert_eq!(arrangement.revision, 1);
        let playback = crate::chapter_audio::playback::prepare(&db, &state, "p", "r-real", 0, false).await?;
        assert_eq!(playback.gap_index, None);
        assert_eq!(playback.entries.iter().filter(|entry| entry.pause_after == Some(pause_after)).count(), 1);
        let inputs: Vec<_> = playback.entries.iter().map(|entry| state.media_path(&entry.media_id).unwrap()).collect();
        let export_path = dir.path().join("chapter-export.wav");
        let duration = crate::chapter_audio::export::write(&inputs, &export_path, None, &std::sync::atomic::AtomicBool::new(false), |_, _| {})?;
        assert!((duration - final_ms - 750.0).abs() < 2.0);
        let exported = hound::WavReader::open(export_path)?;
        assert_eq!(exported.spec().sample_rate, 24000);
        if let Some(output) = std::env::var_os("CASTGLEAN_AUDIO_OUTPUT") {
            let output = std::path::PathBuf::from(output);
            anyhow::ensure!(output.is_absolute(), "output must be an absolute path");
            let mut destination = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(output)?;
            std::io::copy(&mut std::fs::File::open(&final_path)?, &mut destination)?;
        }
        println!(
            "Kokoro real chapter: units={unit_count} audio={:.1}s load={loading:?} synthesize={synthesizing:?}",
            final_ms / 1000.0
        );
        drop(cancel);
        anyhow::Ok(())
    })
    .await
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "current_thread")]
    #[ignore = "explicit Kokoro and MOSS synthesis using prepared weights"]
    async fn real_model_switch_redoes_only_the_changed_character() -> anyhow::Result<()> {
        talechime::run_local(async {
        let fx = fixture().await;
        let root = fx._root.path().join("engine-data");
        let registry = talechime::Registry::with_storage_paths(
            root,
            fx._root.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var_os("CASTGLEAN_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set CASTGLEAN_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let config = |backend: &str, model: &str| UnitConfig {
            backend: backend.into(),
            model: model.into(),
            device: SynthesisDevice::Cpu,
            text_semantics: UnitConfig::current(&registry, backend, model).unwrap(),
        };
        let kokoro = config("kokoro", "1.1-zh-g2pw");
        let moss = config("moss", "nano-candle");
        for config in [&kokoro, &moss] {
            anyhow::ensure!(
                registry.resource_status(&config.backend, Some(&config.model)).await?
                    == talechime::ResourceStatus::Ready,
                "model resources are unavailable: {}/{}", config.backend, config.model
            );
        }
        let mut plan = fixture_plan();
        for unit in &mut plan.units { unit.config = kokoro.clone(); }
        store::finish(
            &fx.db, "r1",
            terminal(ChapterAudioStatus::Cancelled, None, None, None),
        ).await?;
        store::insert(&fx.db, "legacy", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        // Reproduce the pre-v14 storage layout without a legacy writer.
        fx.db.execute_unprepared("UPDATE chapter_audio_runs SET models = NULL WHERE id = 'legacy'").await?;
        fx.db.execute_unprepared("UPDATE chapter_audio_units SET config = NULL WHERE run_id = 'legacy'").await?;
        let (_signal, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry, cancel.clone());
        let start = std::time::Instant::now();
        drive(&fx.db, &fx.state, "legacy", TEXT, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let base = store::find(&fx.db, "legacy").await?;
        anyhow::ensure!(base.adoption == "adopted", "original synthesis failed: {:?}", base.error_detail);
        let base_units = store::units(&fx.db, "legacy").await?;

        fx.db.execute_raw(Statement::from_string(
            DbBackend::Sqlite,
            "UPDATE voice_bindings SET content = replace(replace(replace(content, 'kokoro', 'moss'), '1.1-zh-g2pw', 'nano-candle'), 'zm_009', 'Weiguo') WHERE id = 'b2'",
        )).await?;
        plan.units[2].config = moss;
        plan.units[2].voice = "Weiguo".into();
        let scope = reuse::redo_scope(&base, &base_units, &plan, |unit| fx.state.readable_unit(unit));
        assert_eq!(scope.redo_indexes(), [2]);
        store::derive(&fx.db, &fx.state, store::Derivation {
            run_id: "mixed",
            project_id: "p",
            chapter_id: "c",
            plan: &plan,
            parent: &base,
            kind: ChapterAudioKind::Redo,
            source_check: store::SourceCheck::Fixture,
        }, &scope).await?;
        drive(&fx.db, &fx.state, "mixed", TEXT, &mut synth, &mut cancel, &|_| {}).await?;
        synth.close().await.map_err(anyhow::Error::msg)?;
        let mixed = store::find(&fx.db, "mixed").await?;
        anyhow::ensure!(mixed.adoption == "adopted", "mixed synthesis failed: {:?}", mixed.error_detail);
        for index in [0, 3] {
            assert_eq!(
                std::fs::read(fx.state.unit_path("legacy", index))?,
                std::fs::read(fx.state.unit_path("mixed", index))?,
            );
        }
        assert_eq!(hound::WavReader::open(fx.state.unit_path("mixed", 0))?.spec().sample_rate, 24_000);
        let moss_spec = hound::WavReader::open(fx.state.unit_path("mixed", 2))?.spec();
        assert_eq!((moss_spec.sample_rate, moss_spec.channels), (48_000, 2));
        assert_eq!(
            hound::WavReader::open(fx.state.final_path("mixed"))?.spec(),
            moss_spec
        );

        super::super::arrangement::edit(
            &fx.db, "p", "mixed", 0, "keep-a-pause",
            super::super::arrangement::ChapterPauseEdit::Set { after_index: 0, duration_ms: 750 },
        ).await?;
        let playback = super::super::playback::prepare(&fx.db, &fx.state, "p", "mixed", 0, false).await?;
        assert_eq!(playback.entries.iter().map(|entry| entry.unit_index).collect::<Vec<_>>(), [0, 0, 2, 3]);
        let inputs = playback.entries.iter().map(|entry| fx.state.media_path(&entry.media_id).unwrap()).collect::<Vec<_>>();
        let output = fx._root.path().join("export.wav");
        let duration = super::super::export::materialize(&inputs, &output, || false)?;
        let timeline = playback.entries.iter().map(|entry| entry.duration_ms).sum::<f64>();
        assert!((duration - timeline).abs() < 0.03);
        eprintln!("Kokoro CPU → mixed MOSS CPU redo: {:?}, export {duration:.0} ms", start.elapsed());
        Ok(())
    }).await
    }

    #[cfg(not(windows))]
    #[tokio::test(flavor = "current_thread")]
    #[ignore = "explicit CPU cache benchmark using prepared Kokoro, MOSS or VoxCPM weights"]
    async fn benchmark_chapter_cpu_model_cache() -> anyhow::Result<()> {
        talechime::run_local(async {
        let pair = std::env::var("CASTGLEAN_CPU_CACHE_PAIR")?;
        let mode = std::env::var("CASTGLEAN_CPU_CACHE_MODE")?;
        let (backend, model, other_voice) = match pair.as_str() {
            "moss" => ("moss", "nano-candle", "Weiguo"),
            "voxcpm" => ("voxcpm", "2b-q8_0", "narrator"),
            _ => anyhow::bail!("set CASTGLEAN_CPU_CACHE_PAIR to moss or voxcpm"),
        };
        let memory_override: Option<Box<dyn Fn() -> u64>> = match mode.as_str() {
            // Exercise the production pressure branch on the first CPU switch.
            "single" => Some(Box::new(|| 0)),
            "cached" => None,
            "lifecycle" if pair == "moss" => None,
            _ => anyhow::bail!("set CASTGLEAN_CPU_CACHE_MODE to single, cached, or lifecycle with moss"),
        };
        let fx = fixture().await;
        let registry = talechime::Registry::with_storage_paths(
            fx._root.path().join("engine-data"),
            fx._root.path().join("engine-cache"),
            &talechime::DownloadConfig {
                cache_dir: std::env::var_os("CASTGLEAN_HUB_CACHE")
                    .ok_or_else(|| anyhow::anyhow!("set CASTGLEAN_HUB_CACHE"))?
                    .into(),
                endpoint: None,
                token: None,
            },
            Default::default(),
        )?;
        let config = |backend: &str, model: &str| UnitConfig {
            backend: backend.into(),
            model: model.into(),
            device: SynthesisDevice::Cpu,
            text_semantics: UnitConfig::current(&registry, backend, model).unwrap(),
        };
        let kokoro = config("kokoro", "1.1-zh-g2pw");
        let other = config(backend, model);
        for config in [&kokoro, &other] {
            anyhow::ensure!(
                registry.resource_status(&config.backend, Some(&config.model)).await?
                    == talechime::ResourceStatus::Ready,
                "model resources are unavailable: {}/{}", config.backend, config.model
            );
        }

        let sentences = ["晨光照进小屋。", "我们沿着河边走。", "树叶在风中摇动。", "远处传来一阵钟声。"];
        let text = sentences.concat();
        store::finish(&fx.db, "r1", terminal(ChapterAudioStatus::Cancelled, None, None, None)).await?;
        fx.db.execute_raw(Statement::from_sql_and_values(
            DbBackend::Sqlite,
            "UPDATE chapters SET \"end\" = ? WHERE id = 'c'",
            [(text.len() as i32).into()],
        )).await?;
        let mut plan = fixture_plan();
        let mut start = 0;
        plan.units = sentences.into_iter().enumerate().map(|(index, sentence)| {
            let end = start + sentence.len() as u32;
            let range = ByteRange { start, end };
            start = end;
            let alternate = index % 2 != 0;
            PlannedUnit {
                segment_id: format!("s{index}"),
                range,
                line: 0,
                target: (if alternate {
                    BindingTarget::Character { character_id: "x".into() }
                } else {
                    BindingTarget::Narrator
                }).into(),
                voice: if alternate { other_voice } else { "zf_001" }.into(),
                config: if alternate { other.clone() } else { kokoro.clone() },
                empty: false,
            }
        }).collect();
        store::insert(&fx.db, "cpu-cache-bench", "p", "c", &plan, store::SourceCheck::Fixture).await?;
        if mode == "lifecycle" {
            return exercise_cpu_cache_lifecycle(&fx, registry, &text, kokoro, other).await;
        }

        let (_sender, mut cancel) = idle();
        let mut synth = ChapterSynth::new(registry, cancel.clone());
        synth.memory_override = memory_override;
        synth.benchmark_seed = Some(42);
        let first = std::cell::Cell::new(None);
        let started = std::time::Instant::now();
        let result = drive(&fx.db, &fx.state, "cpu-cache-bench", &text, &mut synth, &mut cancel, &|row| {
            if first.get().is_none() && row.completed_units > 0 {
                first.set(Some(started.elapsed()));
            }
            fx.seen.borrow_mut().push(row);
        }).await;
        let cleanup = synth.close().await;
        let elapsed = started.elapsed();
        result?;
        cleanup.map_err(anyhow::Error::msg)?;
        assert!(synth.loaded.is_none() && synth.standby.is_none());
        let row = store::find(&fx.db, "cpu-cache-bench").await?;
        anyhow::ensure!(row.status == "succeeded", "benchmark failed: {:?}", row.error_detail);
        let units = store::units(&fx.db, "cpu-cache-bench").await?;
        assert_eq!(units.len(), sentences.len());
        for unit in &units {
            assert!(fx.state.readable_unit(unit));
        }
        let loading: Vec<_> = fx.seen.borrow().iter()
            .filter(|row| row.stage == "loading")
            .filter_map(|row| row.current_index)
            .collect();
        assert!(loading.len() <= synth.load_count);
        let mut generating: Vec<_> = fx.seen.borrow().iter()
            .filter(|row| row.stage == "generating")
            .filter_map(|row| row.current_index)
            .collect();
        generating.dedup();
        assert_eq!(generating, [0, 1, 2, 3]);
        let first = first.get().expect("first unit was published");
        use sha2::Digest;
        let audio = std::fs::read(fx.state.final_path("cpu-cache-bench"))?;
        let audio_sha = sha2::Sha256::digest(audio);
        println!("CPU_CACHE_BENCH pair={pair} mode={mode} loads={} first_ms={} total_ms={} audio_ms={:.0} sha256={audio_sha:x}",
            synth.load_count, first.as_millis(), elapsed.as_millis(), row.final_duration_ms.unwrap());
        if mode == "single" {
            assert_eq!(synth.load_count, 4);
            assert!(!synth.cpu_cache_enabled, "the pressure branch must disable the extra slot");
        } else if synth.cpu_cache_enabled {
            assert_eq!(synth.load_count, 2);
        }
        Ok(())
    }).await
    }

    #[cfg(not(windows))]
    async fn exercise_cpu_cache_lifecycle(
        fx: &Fixture,
        registry: talechime::Registry,
        text: &str,
        first_config: UnitConfig,
        second_config: UnitConfig,
    ) -> anyhow::Result<()> {
        const RUN: &str = "cpu-cache-bench";
        let make_synth = |cancel| {
            let mut synth = ChapterSynth::new(registry.clone(), cancel);
            synth.memory_override = Some(Box::new(|| 16 << 30));
            synth.benchmark_seed = Some(42);
            synth
        };
        let (sender, mut cancel) = idle();
        let mut synth = make_synth(cancel.clone());
        let result = drive(
            &fx.db,
            &fx.state,
            RUN,
            text,
            &mut synth,
            &mut cancel,
            &|row| {
                if row.completed_units == 2 {
                    sender.send_replace(true);
                }
            },
        )
        .await;
        let had_standby = synth.standby.is_some();
        let cleanup = synth.close().await;
        result?;
        cleanup.map_err(anyhow::Error::msg)?;
        assert!(had_standby);
        assert!(synth.loaded.is_none() && synth.standby.is_none());
        assert_eq!(synth.load_count, 2);
        assert_eq!(store::find(&fx.db, RUN).await?.status, "cancelled");
        let before = store::units(&fx.db, RUN).await?;
        assert_eq!(
            before
                .iter()
                .map(|unit| unit.status.as_str())
                .collect::<Vec<_>>(),
            ["done", "done", "pending", "pending"]
        );

        store::resume(&fx.db, RUN, store::SourceCheck::Fixture).await?;
        let (_sender, mut cancel) = idle();
        let mut synth = make_synth(cancel.clone());
        let remaining = RefCell::new(Vec::new());
        drive(
            &fx.db,
            &fx.state,
            RUN,
            text,
            &mut synth,
            &mut cancel,
            &|row| {
                if row.stage == "generating"
                    && let Some(index) = row.current_index
                {
                    remaining.borrow_mut().push(index);
                }
            },
        )
        .await?;
        assert_eq!(*remaining.borrow(), [2, 3]);
        assert_eq!(synth.load_count, 2);
        let after = store::units(&fx.db, RUN).await?;
        for (old, resumed) in before[..2].iter().zip(&after) {
            assert_eq!(old.media_id, resumed.media_id);
            assert!(fx.state.readable_unit(resumed));
        }
        assert_eq!(store::find(&fx.db, RUN).await?.status, "succeeded");

        // Pressure must be observed before eviction. Subsequent reads report ample memory.
        assert!(synth.standby.is_some());
        let first_probe = std::cell::Cell::new(true);
        synth.memory_override = Some(Box::new(move || {
            if first_probe.replace(false) {
                0
            } else {
                16 << 30
            }
        }));
        let mut third_config = first_config.clone();
        third_config.model = "missing-test-model".into();
        assert!(synth.load(third_config).await.is_err());
        assert!(!synth.cpu_cache_enabled);
        assert!(synth.standby.is_none());
        synth.load(first_config).await.map_err(anyhow::Error::msg)?;
        synth
            .load(second_config)
            .await
            .map_err(anyhow::Error::msg)?;
        assert!(
            synth.standby.is_none(),
            "memory recovery cannot re-enable the cache"
        );
        synth.close().await.map_err(anyhow::Error::msg)?;
        Ok(())
    }
}
