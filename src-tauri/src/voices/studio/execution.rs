//! Inference objects never leave the existing engine owner thread.
use super::tasks::exclusive;
use super::*;
use crate::chapter_audio::plan::preview::Part;
use crate::engine::{
    InferenceDevice, RenderEngine, SynthVoice, SynthesisMode, cancelled, encode_wav,
};
use crate::generation::{GenerationReport, millis};
use std::rc::Rc;
use talechime::{DesignOptions, Engine, ModelOptions, VoiceStudio};
use tauri::Manager;
use tauri_specta::Event;
use tokio::sync::{Semaphore, watch};

#[derive(Default)]
struct PreviewTiming {
    synth_ms: f64,
    audio_ms: f64,
    first_pcm_ms: Option<u64>,
}

struct AuditionEvent<'a> {
    operation: uuid::Uuid,
    backend: &'a str,
    model: &'a str,
    preference: Option<InferenceDevice>,
    epoch: Option<tokio_util::sync::CancellationToken>,
    profile: Option<crate::engine::rocm::Profile>,
    device: InferenceDevice,
    source: &'static str,
}

impl<'a> AuditionEvent<'a> {
    fn new(request: &'a StudioRequest) -> Option<Self> {
        let StudioRequest::Audition {
            backend,
            model,
            device,
            voice,
            ..
        } = request
        else {
            return None;
        };
        let source = match voice {
            VoiceSelection::Preset { .. } => "preset",
            VoiceSelection::Library {
                version: Some(_), ..
            } => "version",
            VoiceSelection::Library { version: None, .. } => "library",
            VoiceSelection::Candidate { .. } => "candidate",
        };
        Some(Self {
            operation: uuid::Uuid::new_v4(),
            model,
            preference: None,
            epoch: None,
            profile: None,
            backend: if crate::telemetry::known_backend(backend) {
                backend
            } else {
                "other"
            },
            device: *device,
            source,
        })
    }

    fn capture(&self, app: &tauri::AppHandle, event: &'static str, mut fields: serde_json::Value) {
        fields["operation_id"] = self.operation.to_string().into();
        let Some(epoch) = &self.epoch else { return };
        fields["device_preference"] = self.preference.map_or("auto", |d| d.as_str()).into();
        crate::telemetry::inference::dimensions(
            &mut fields,
            self.backend,
            self.model,
            self.device,
            self.profile.as_ref(),
        );
        fields["voice_source"] = self.source.into();
        crate::telemetry::capture_owned(app, epoch, event, fields);
    }
}

fn publish(
    app: &tauri::AppHandle,
    id: u32,
    state: JobState,
    stage: &str,
    result: Option<JobResult>,
) {
    let update = app
        .state::<StudioState>()
        .tasks
        .lock()
        .ok()
        .and_then(|mut tasks| {
            let private = tasks.is_private(id);
            tasks.update(id, state, stage, result).filter(|_| !private)
        });
    if let Some(job) = update {
        let _ = StudioUpdate(job).emit(app);
    }
}
fn commit(
    app: &tauri::AppHandle,
    id: u32,
    produce: impl FnOnce(&mut super::store::Store) -> JobResult,
) -> JobResult {
    let state = app.state::<StudioState>();
    let mut tasks = state.tasks.lock().map_err(|_| "studio unavailable")?;
    if tasks.cancelled(id) {
        return Err("cancelled".into());
    }
    let mut store = state.store.lock().map_err(|_| "studio unavailable")?;
    let output = produce(&mut store)?;
    let private = tasks.is_private(id);
    let update = tasks.update(
        id,
        JobState::Succeeded,
        "finished",
        Some(Ok(output.clone())),
    );
    drop(tasks);
    if let Some(job) = update.filter(|_| !private) {
        let _ = StudioUpdate(job).emit(app);
    }
    Ok(output)
}
pub(crate) async fn run(app: tauri::AppHandle, job: StudioJob, gate: Rc<Semaphore>) {
    let queued_at = std::time::Instant::now();
    let Some(cancel) = app
        .state::<StudioState>()
        .tasks
        .lock()
        .ok()
        .and_then(|tasks| tasks.cancellation(job.id).ok())
    else {
        return;
    };
    let mut audition = AuditionEvent::new(&job.request);
    if let Some(event) = &mut audition {
        crate::engine::acceleration::ensure(&app).await;
        event.preference = crate::engine::acceleration::preference(&app);
        event.epoch = crate::telemetry::analytics_epoch(&app);
        event.profile = event.epoch.as_ref().and_then(|_| {
            crate::telemetry::inference::profile(&app, event.device, event.backend, event.model)
        });
        event.capture(&app, "voice_audition_started", serde_json::json!({}));
    }
    let mut phase = "admission";
    let result = exclusive(&gate, cancel.clone(), |mut cancel| {
        let app = &app;
        let job = &job;
        let phase = &mut phase;
        let audition = audition.as_ref();
        async move { execute(app, job, &mut cancel, queued_at.elapsed(), audition, phase).await }
    })
    .await;
    if *cancel.borrow() {
        if result.is_err()
            && let Some(event) = &audition
        {
            event.capture(
                &app,
                "voice_audition_cancelled",
                serde_json::json!({"stage":phase}),
            );
        }
        publish(&app, job.id, JobState::Cancelled, "cancelled", None);
    } else {
        let state = if result.is_ok() {
            JobState::Succeeded
        } else {
            match &job.request {
                StudioRequest::Design { .. } => {
                    tracing::error!(name: "host.voice_design_failed", "voice design failed")
                }
                StudioRequest::Audition {
                    backend, device, ..
                } => {
                    if let Some(event) = &audition {
                        event.capture(
                            &app,
                            "audition_inference_failed",
                            serde_json::json!({"stage":phase}),
                        );
                    }
                    tracing::error!(target: "reported", event = "voice_audition_failed", phase, device = device.as_str());
                    if let Err(error) = &result {
                        crate::telemetry::Failure::Audition(backend, *device, phase, error)
                            .capture(&app);
                    }
                }
            }
            JobState::Failed
        };
        publish(&app, job.id, state, "finished", Some(result));
    }
}
async fn execute(
    app: &tauri::AppHandle,
    job: &StudioJob,
    cancel: &mut watch::Receiver<bool>,
    wait: std::time::Duration,
    event: Option<&AuditionEvent<'_>>,
    phase: &mut &'static str,
) -> JobResult {
    if app
        .state::<crate::engine::EngineState>()
        .active_preparations()?
        > 0
    {
        return Err("model resources are being prepared; try again after completion".into());
    }
    let registry = app
        .state::<crate::engine::EngineState>()
        .registry()
        .map_err(|e| e.to_string())?;
    let voices = app
        .state::<super::super::VoiceState>()
        .library
        .root()
        .to_owned();

    match &job.request {
        StudioRequest::Design {
            engine,
            device,
            name,
            description,
            text,
            seed,
        } => {
            let studio = VoiceStudio::at_registry(&registry, &voices).map_err(|e| e.to_string())?;
            let options = DesignOptions {
                engine: Some(engine.clone()),
                device: (*device).into(),
                name: Some(name.clone()),
                description: description.clone(),
                text: Some(text.clone()),
                id: Some(format!("voice-{}", uuid::Uuid::new_v4().simple())),
                seed: seed.map(u64::from),
            };
            publish(app, job.id, JobState::Running, "designing", None);
            let started = std::time::Instant::now();
            let (tx, _rx) = tokio::sync::mpsc::channel(16);
            let candidate = tokio::select! { result = studio.design_candidate(options, tx) => result.map_err(|e| e.to_string())?,
            _ = cancelled(cancel) => return Err("cancelled".into()) };
            commit(app, job.id, |store| {
                let view = store.add(candidate)?;
                Ok(JobOutput {
                    report: Some(GenerationReport {
                        synth_ms: millis(started.elapsed().as_secs_f64() * 1000.),
                        audio_ms: millis(view.voice.duration * 1000.),
                        ..Default::default()
                    }),
                    candidate: Some(view.id),
                    audio: Some(view.audio),
                })
            })
        }
        StudioRequest::Audition {
            backend,
            model,
            device,
            voice,
            text,
            style,
            book,
        } => {
            let mut report = GenerationReport::default();
            let parts = if let Some(book) = book {
                publish(app, job.id, JobState::Running, "segmenting", None);
                let preset = match voice {
                    VoiceSelection::Preset { voice } => Some(voice.as_str()),
                    _ => None,
                };
                let planning =
                    book.plan(app, text, (backend, model), preset, &mut report, |stage| {
                        publish(app, job.id, JobState::Running, stage, None)
                    });
                tokio::select! {
                  result = planning => result.map_err(|_| "book excerpt unavailable".to_owned())?,
                  _ = cancelled(cancel) => return Err("cancelled".into())
                }
            } else {
                report.directed = u32::from(style.is_some());
                report.explicit = report.directed;
                vec![Part {
                    text: text.clone(),
                    instruction: style.clone(),
                    mode: SynthesisMode::Preview,
                }]
            };
            publish(app, job.id, JobState::Running, "loading", None);
            let started = std::time::Instant::now();
            let revision = crate::engine::catalog::text_revision(&registry, backend, model);
            *phase = "load";

            if !crate::engine::acceleration::usable(app, *device) {
                return Err("device unavailable".into());
            }
            let engine = if matches!(device, InferenceDevice::Cuda | InferenceDevice::Rocm) {
                #[cfg(any(windows, target_os = "linux", test))]
                {
                    if *device == InferenceDevice::Cuda
                        && !crate::tts_routing::policy::cuda_available(app, backend, model, false)
                    {
                        return Err("CUDA device unavailable".into());
                    }
                    let session = crate::engine::gpu_client::load_isolated(
                        *device, app, &registry, &voices, backend, model, cancel,
                    )
                    .await
                    .map_err(|e| e.to_string())?;
                    PreviewEngine::Isolated(Box::new(session))
                }
                #[cfg(not(any(windows, target_os = "linux", test)))]
                return Err("GPU device unavailable".into());
            } else {
                let mut options = ModelOptions::new(backend, registry.root());
                options.model = Some(model.clone());
                options.device = (*device).into();
                options.voices = Some(voices);
                let engine = Engine::load(&registry, options, |event| progress(app, job.id, event))
                    .await
                    .map_err(|e| e.to_string())?;
                PreviewEngine::Local(Box::new(engine))
            };
            if *cancel.borrow() {
                engine.close().await.map_err(|e| e.to_string())?;
                return Err("cancelled".into());
            }
            let load_ms = started.elapsed().as_secs_f64() * 1000.0;
            report.load_ms = millis(load_ms);
            let mut timing = PreviewTiming::default();
            let result = audition(
                app,
                job.id,
                engine,
                voice,
                parts,
                report,
                cancel,
                &mut timing,
                phase,
            )
            .await;
            if result.is_ok()
                && let Some(event) = event
            {
                event.capture(
                    app,
                    "voice_audition_completed",
                    serde_json::json!({
                        "first_pcm_ms":timing.first_pcm_ms,"cold_load":true,"wait_ms":wait.as_millis() as u64,"load_ms":load_ms.round() as u64,
                        "synth_ms":timing.synth_ms.round() as u64,"audio_ms":timing.audio_ms.round() as u64,
                        "rtf":(timing.audio_ms>0.0).then(||timing.synth_ms/timing.audio_ms),
                    }),
                );
            }
            if result.is_ok()
                && let Some(revision) = revision
                && let Some(db) = app.try_state::<sea_orm::DatabaseConnection>()
            {
                let wait_ms = wait.as_secs_f64() * 1000.0;
                if let Err(error) = crate::tts_routing::sample(
                    db.inner(),
                    crate::tts_routing::Sample {
                        backend,
                        model,
                        revision: &revision,
                        device: device.as_str(),
                        cold: true,
                        preview: true,
                        wait_ms,
                        load_ms,
                        first_ms: Some(wait_ms + started.elapsed().as_secs_f64() * 1000.0),
                        synth_ms: timing.synth_ms,
                        audio_ms: timing.audio_ms,
                    },
                )
                .await
                {
                    tracing::debug!(%error, "could not record Studio synthesis timing");
                }
            }
            result
        }
    }
}
enum PreviewEngine {
    Local(Box<Engine>),
    #[cfg(any(windows, target_os = "linux", test))]
    Isolated(Box<crate::engine::gpu_client::GpuSession>),
}

impl PreviewEngine {
    fn render(&mut self) -> RenderEngine<'_> {
        match self {
            Self::Local(engine) => RenderEngine::Local(engine),
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => RenderEngine::Isolated(session),
        }
    }

    async fn close(self) -> anyhow::Result<()> {
        match self {
            Self::Local(mut engine) => Ok(engine.close().await?),
            #[cfg(any(windows, target_os = "linux", test))]
            Self::Isolated(session) => session.close().await,
        }
    }
}

#[expect(
    clippy::too_many_arguments,
    reason = "The Studio invocation includes timing and cancellation"
)]
async fn audition(
    app: &tauri::AppHandle,
    id: u32,
    mut owner: PreviewEngine,
    voice: &VoiceSelection,
    parts: Vec<Part>,
    mut report: GenerationReport,
    cancel: &mut watch::Receiver<bool>,
    timing: &mut PreviewTiming,
    phase: &mut &'static str,
) -> JobResult {
    let result = async {
        *phase = "reference";
        let mut engine = owner.render();
        let (voice, asset) = match voice {
            VoiceSelection::Preset { voice } => (
                SynthVoice::preset(&mut engine, voice, cancel, || {
                    publish(app, id, JobState::Running, "preparing_voice", None)
                })
                .await
                .map_err(|e| e.to_string())?,
                None,
            ),
            VoiceSelection::Library { id, version: None } => {
                // The worker owns a private voice library. Only the host can resolve a saved ID.
                let selected = match &engine {
                    RenderEngine::Local(_) => id.clone(),
                    #[cfg(any(windows, target_os = "linux", test))]
                    RenderEngine::Isolated(_) => {
                        let library = engine.library().map_err(|e| e.to_string())?;
                        let asset = library.get(id).map_err(|e| e.to_string())?;
                        let reference = library
                            .load_reference(id, asset.fingerprint())
                            .map_err(|e| e.to_string())?;
                        engine
                            .install(&reference, cancel)
                            .await
                            .map_err(|e| e.to_string())?
                    }
                };
                (SynthVoice::Direct(selected), Some(id.clone()))
            }
            VoiceSelection::Library {
                id,
                version: Some(version),
            } => {
                let reference =
                    versions::audition_reference(app.clone(), id.clone(), version.clone()).await?;
                let voice = engine
                    .install(&reference, cancel)
                    .await
                    .map_err(|e| e.to_string())?;
                (SynthVoice::Direct(voice), Some(id.clone()))
            }
            VoiceSelection::Candidate { id } => {
                let reference = app
                    .state::<StudioState>()
                    .store
                    .lock()
                    .map_err(|_| "studio unavailable")?
                    .reference(id)?;
                let voice = engine
                    .install(&reference, cancel)
                    .await
                    .map_err(|e| e.to_string())?;
                (SynthVoice::Direct(voice), None)
            }
        };
        *phase = "synthesis";
        let synth_started = std::time::Instant::now();
        let total = parts.len() as u32;
        let mut output = crate::engine::Accumulator::default();
        for (index, part) in parts.into_iter().enumerate() {
            if *cancel.borrow() {
                return Err("cancelled".into());
            }
            if let Ok(mut tasks) = app.state::<StudioState>().tasks.lock() {
                tasks.count(id, index as u32, total, report);
            }
            publish(app, id, JobState::Running, "generating", None);
            let (pcm, first) = crate::telemetry::inference::timed(voice.synthesize(
                &mut engine,
                &part.text,
                part.instruction,
                Default::default(),
                part.mode,
                cancel,
            ))
            .await;
            if index == 0 {
                timing.first_pcm_ms = first;
            }
            let pcm = pcm.map_err(|e| e.to_string())?;
            output.push(&pcm)?;
        }
        let pcm = output.finish()?;
        (timing.synth_ms, timing.audio_ms) = (
            synth_started.elapsed().as_secs_f64() * 1000.0,
            pcm.samples.len() as f64 / f64::from(pcm.channels) / f64::from(pcm.sample_rate)
                * 1000.0,
        );
        report.synth_ms = millis(timing.synth_ms);
        report.audio_ms = millis(timing.audio_ms);
        if let Ok(mut tasks) = app.state::<StudioState>().tasks.lock() {
            tasks.count(id, total, total, report);
        }
        publish(app, id, JobState::Running, "encoding", None);
        *phase = "encode";
        let wav = encode_wav(&pcm)?;
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        Ok::<_, String>((wav, asset))
    }
    .await;
    let closed = owner.close().await.map_err(|e| e.to_string());
    match result {
        Ok((wav, asset)) => {
            *phase = "shutdown";
            closed?;
            *phase = "store";
            commit(app, id, |store| {
                let audio = store.audio(&wav, asset)?;
                Ok(JobOutput {
                    report: Some(report),
                    candidate: None,
                    audio: Some(audio),
                })
            })
        }
        Err(error) => {
            let _ = closed;
            Err(error)
        }
    }
}
fn progress(app: &tauri::AppHandle, id: u32, event: talechime::Event) {
    let stage = match event {
        talechime::Event::ResourceState { .. } => "loading",
        talechime::Event::ModelProgress { .. } => "downloading",
        _ => return,
    };
    publish(app, id, JobState::Running, stage, None);
}

#[cfg(test)]
mod analytics_tests {
    use super::*;
    #[test]
    fn audition_dimensions_are_finite_and_operation_ids_are_unique() {
        let request = |backend: &str| StudioRequest::Audition {
            book: None,
            backend: backend.to_owned(),
            model: "SECRET".into(),
            device: InferenceDevice::Cuda,
            voice: VoiceSelection::Candidate {
                id: "SECRET".into(),
            },
            text: "SECRET".into(),
            style: None,
        };
        for backend in ["moss", "omnivoice", "indextts", "SECRET"] {
            let req = request(backend);
            let event = AuditionEvent::new(&req).unwrap();
            assert_eq!(
                event.backend,
                if backend == "SECRET" {
                    "other"
                } else {
                    backend
                }
            );
            assert_eq!(event.device, InferenceDevice::Cuda);
            assert_eq!(event.source, "candidate");
            assert_ne!(event.operation, AuditionEvent::new(&req).unwrap().operation);
        }
    }
}
