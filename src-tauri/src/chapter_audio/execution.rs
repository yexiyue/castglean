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
use tauri_specta::Event;
use tokio::sync::{Semaphore, watch};

mod memory;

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
        let selected = if needs_load {
            synth.load(config).await
        } else {
            synth.select_loaded(&config).await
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
        let pcm = match result {
            Ok(pcm) => pcm,
            Err(detail) if detail == "cancelled" && *cancel.borrow() => continue,
            Err(detail) => {
                tracing::error!(
                    event = "unit_failed",
                    run_id,
                    unit = index,
                    error_code = code::SYNTHESIS,
                );
                tracing::debug!(target: "perf", event = "unit_failed", run_id, unit = index,
                    elapsed_ms = unit_started.elapsed().as_millis() as u64);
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
            );
            tracing::debug!(target: "perf", event = "unit_failed", run_id, unit = index,
                elapsed_ms = unit_started.elapsed().as_millis() as u64);
            notify(store::finish(db, run_id, fail(code::WRITE, None).await).await?);
            return Ok(());
        };
        let media = store::media_id();
        state.publish_media(&media, path.clone());
        let bytes = std::fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
        tracing::debug!(
            target: "perf",
            event = "unit_completed",
            run_id,
            unit = index,
            audio_duration_ms = duration_ms,
            elapsed_ms = unit_started.elapsed().as_millis() as u64,
            bytes,
        );
        notify(store::complete_unit(db, run_id, &unit.id, Some((&media, duration_ms))).await?);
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
                if let Ok(view) = store::run_view(&db, &state, &row).await {
                    let _ = ChapterAudioUpdate(view).emit(&app);
                }
            }
        }
    });
    let notify = |row: run::Model| {
        let _ = updates.send(row);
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
        let Ok(text) = crate::project::source_asset_text(&sources, &row.source_sha256) else {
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
        if let Err(error) = synth.close().await {
            tracing::warn!(event = "chapter_engine_close_failed", %error, run_id);
        }
        driven
    }
    .await;
    if outcome.is_err() {
        // 持久化自身失败：尽力落一个失败终态，不留下悬空的活动任务。
        if let Ok(row) = store::finish(
            &db,
            &run_id,
            terminal(ChapterAudioStatus::Failed, Some(code::WRITE), None, None),
        )
        .await
        {
            notify(row);
        }
    }
    if let Ok(row) = store::find(&db, &run_id).await {
        tracing::debug!(target: "perf", event = "chapter_audio_execution", run_id,
            status = %row.status, units = row.unit_count, completed = row.completed_units,
            duration_ms = started.elapsed().as_millis() as u64);
    }
    drop(permit);
    state.finish(&run_id);
    drop(updates);
    let _ = forwarder.await;
}

#[cfg(test)]
pub(super) mod tests;
