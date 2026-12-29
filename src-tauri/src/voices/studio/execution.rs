//! Inference objects never leave the existing engine owner thread.
use super::tasks::exclusive;
use super::*;
use crate::engine::{SynthVoice, SynthesisMode, cancelled, encode_wav};
use std::rc::Rc;
use talechime::{DesignOptions, Engine, ModelOptions, VoiceStudio};
use tauri::Manager;
use tauri_specta::Event;
use tokio::sync::{Semaphore, watch};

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
        Some(Ok(JobOutput {
            candidate: output.candidate.clone(),
            audio: output.audio.clone(),
        })),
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
    let result = exclusive(&gate, cancel.clone(), |mut cancel| {
        let app = &app;
        let job = &job;
        async move {
            publish(app, job.id, JobState::Running, "loading", None);
            execute(app, job, &mut cancel, queued_at.elapsed()).await
        }
    })
    .await;
    if *cancel.borrow() {
        publish(&app, job.id, JobState::Cancelled, "cancelled", None);
    } else {
        let state = if result.is_ok() {
            JobState::Succeeded
        } else {
            match job.request {
                StudioRequest::Design { .. } => {
                    tracing::error!(name: "host.voice_design_failed", "voice design failed")
                }
                StudioRequest::Audition { .. } => {
                    tracing::error!(name: "host.voice_audition_failed", "voice audition failed")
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
    let studio = VoiceStudio::at_registry(&registry, &voices).map_err(|e| e.to_string())?;
    match &job.request {
        StudioRequest::Design {
            engine,
            device,
            name,
            description,
            text,
            seed,
        } => {
            let options = DesignOptions {
                engine: Some(engine.clone()),
                device: (*device).into(),
                name: Some(name.clone()),
                description: description.clone(),
                text: Some(text.clone()),
                id: Some(format!("voice-{}", uuid::Uuid::new_v4().simple())),
                seed: seed.map(u64::from),
            };
            let (tx, _rx) = tokio::sync::mpsc::channel(16);
            let candidate = tokio::select! { result = studio.design_candidate(options, tx) => result.map_err(|e| e.to_string())?,
            _ = cancelled(cancel) => return Err("cancelled".into()) };
            commit(app, job.id, |store| {
                let view = store.add(candidate)?;
                Ok(JobOutput {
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
        } => {
            let started = std::time::Instant::now();
            let revision = crate::engine::catalog::text_revision(&registry, backend, model);
            let mut options = ModelOptions::new(backend, registry.root());
            options.model = Some(model.clone());
            options.device = (*device).into();
            options.voices = Some(voices);
            // Loading may own blocking backend work. Keep the slot until it finishes,
            // then close the engine before acknowledging cancellation.
            let mut engine = Engine::load(&registry, options, |event| progress(app, job.id, event))
                .await
                .map_err(|e| e.to_string())?;
            if *cancel.borrow() {
                engine.close().await.map_err(|e| e.to_string())?;
                return Err("cancelled".into());
            }
            let load_ms = started.elapsed().as_secs_f64() * 1000.0;
            let mut timing = (0.0, 0.0);
            let result = audition(
                app,
                job.id,
                engine,
                voice,
                text,
                style.clone(),
                cancel,
                &mut timing,
            )
            .await;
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
                        synth_ms: timing.0,
                        audio_ms: timing.1,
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
#[expect(
    clippy::too_many_arguments,
    reason = "The Studio invocation includes timing and cancellation"
)]
async fn audition(
    app: &tauri::AppHandle,
    id: u32,
    mut engine: Engine,
    voice: &VoiceSelection,
    text: &str,
    style: Option<String>,
    cancel: &mut watch::Receiver<bool>,
    timing: &mut (f64, f64),
) -> JobResult {
    let result = async {
        let (voice, asset) = match voice {
            VoiceSelection::Preset { voice } => (
                SynthVoice::preset(
                    &mut crate::engine::RenderEngine::Local(&engine),
                    voice,
                    cancel,
                    || publish(app, id, JobState::Running, "preparing_voice", None),
                )
                .await
                .map_err(|e| e.to_string())?,
                None,
            ),
            VoiceSelection::Library { id, version: None } => {
                (SynthVoice::Direct(id.clone()), Some(id.clone()))
            }
            VoiceSelection::Library {
                id,
                version: Some(version),
            } => {
                let reference =
                    versions::audition_reference(app.clone(), id.clone(), version.clone()).await?;
                let voice = engine
                    .install_candidate(&reference)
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
                    .install_candidate(&reference)
                    .await
                    .map_err(|e| e.to_string())?;
                (SynthVoice::Direct(voice), None)
            }
        };
        publish(app, id, JobState::Running, "generating", None);
        let synth_started = std::time::Instant::now();
        let pcm = voice
            .synthesize(
                &mut crate::engine::RenderEngine::Local(&engine),
                text,
                style,
                Default::default(),
                SynthesisMode::Preview,
                cancel,
            )
            .await
            .map_err(|e| e.to_string())?;
        *timing = (
            synth_started.elapsed().as_secs_f64() * 1000.0,
            pcm.samples.len() as f64 / f64::from(pcm.channels) / f64::from(pcm.sample_rate)
                * 1000.0,
        );
        let wav = encode_wav(&pcm)?;
        if *cancel.borrow() {
            return Err("cancelled".into());
        }
        Ok::<_, String>((wav, asset))
    }
    .await;
    let closed = engine.close().await.map_err(|e| e.to_string());
    match result {
        Ok((wav, asset)) => {
            closed?;
            commit(app, id, |store| {
                let audio = store.audio(&wav, asset)?;
                Ok(JobOutput {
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
        talechime::Event::ResourceState { stage, .. } => stage,
        talechime::Event::ModelProgress { .. } => "downloading".into(),
        _ => return,
    };
    publish(app, id, JobState::Running, &stage, None);
}
