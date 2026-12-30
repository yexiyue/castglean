//! Only the Send CPU session crosses into the blocking pool. The slot, gate
//! and eviction decisions remain on the engine LocalSet.
use super::policy::{INVALID_OUTPUT, can_retain, validate_output};
use super::{BACKEND, CANCELLED, CHANGED, FAILED, MODEL, UNAVAILABLE, code, entry};
use crate::engine::{EngineState, events::ModelResourceUpdate};
use std::{cell::RefCell, path::Path, rc::Rc};
use talechime::dialogue::DialogueIsolator;
use tauri::{AppHandle, Manager};
use tokio::sync::{Semaphore, SemaphorePermit};
use tokio_util::sync::CancellationToken;

pub(in crate::engine) enum Job {
    Warm(CancellationToken),
    Isolate {
        samples: Vec<f32>,
        rate: u32,
        cancel: CancellationToken,
    },
    Release,
}

impl Job {
    async fn acquire<'a>(&self, gate: &'a Semaphore) -> Result<SemaphorePermit<'a>, &'static str> {
        let permit = match self {
            Self::Warm(cancel) | Self::Isolate { cancel, .. } => tokio::select! {
                biased;
                () = cancel.cancelled() => return Err(CANCELLED),
                permit = gate.acquire() => permit,
            },
            Self::Release => gate.acquire().await,
        };
        permit.map_err(|_| FAILED)
    }

    fn run(
        self,
        cache: &Path,
        slot: &mut Option<DialogueIsolator>,
    ) -> Result<Vec<f32>, &'static str> {
        if let Self::Warm(cancel) | Self::Isolate { cancel, .. } = &self
            && cancel.is_cancelled()
        {
            return Err(CANCELLED);
        }
        if slot.is_none() {
            *slot = Some(DialogueIsolator::load(cache).map_err(code)?);
        }
        let Self::Isolate {
            samples,
            rate,
            cancel,
        } = self
        else {
            return Ok(Vec::new());
        };
        let output = slot
            .as_mut()
            .ok_or(FAILED)?
            .isolate(cache, &samples, rate, || cancel.is_cancelled())
            .map_err(code)?;
        validate_output(output, samples.len())
    }
}

#[derive(Clone, Default)]
pub(in crate::engine) struct Session(Rc<RefCell<Option<DialogueIsolator>>>);

impl Session {
    // select! evaluates guards only once, before the worker may return its
    // model. Keep the timer armed while a task owns another slot reference.
    pub(in crate::engine) fn needs_pressure_check(&self) -> bool {
        Rc::strong_count(&self.0) > 1 || self.0.borrow().is_some()
    }

    pub(in crate::engine) fn trim(&self) {
        if self.0.borrow().is_some()
            && !can_retain(crate::chapter_audio::available_synthesis_memory())
        {
            self.0.borrow_mut().take();
        }
    }

    pub(in crate::engine) async fn execute(
        self,
        app: &AppHandle,
        gate: &Semaphore,
        job: Job,
    ) -> Result<Vec<f32>, String> {
        let state = app.state::<EngineState>();
        let host = app.clone();
        let result = self
            .dispatch(gate, job, move |job, slot| {
                if matches!(job, Job::Release) {
                    *slot = None;
                    return Ok(Vec::new());
                }
                let config = host
                    .state::<EngineState>()
                    .download_config()
                    .map_err(|_| UNAVAILABLE)?;
                job.run(&config.cache_dir, slot)
            })
            .await;
        if matches!(result, Err(UNAVAILABLE | CHANGED)) {
            refresh(app, &state).await;
        }
        result.map_err(String::from)
    }

    async fn dispatch(
        self,
        gate: &Semaphore,
        job: Job,
        work: impl FnOnce(Job, &mut Option<DialogueIsolator>) -> Result<Vec<f32>, &'static str>
        + Send
        + 'static,
    ) -> Result<Vec<f32>, &'static str> {
        let _permit = job.acquire(gate).await?;
        let mut slot = self.0.borrow_mut().take();
        // Do not race the JoinHandle with cancellation. The worker checks the
        // token itself and keeps both the removal lease and inference permit.
        let (slot, result) = tokio::task::spawn_blocking(move || {
            let result = work(job, &mut slot);
            if matches!(result, Err(UNAVAILABLE | CHANGED | FAILED | INVALID_OUTPUT))
                || !can_retain(crate::chapter_audio::available_synthesis_memory())
            {
                slot = None;
            }
            (slot, result)
        })
        .await
        .map_err(|_| FAILED)?;
        *self.0.borrow_mut() = slot;
        result
    }
}

async fn refresh(app: &AppHandle, state: &EngineState) {
    // An active transfer owns its own terminal event. A late load failure
    // must not invalidate that task id or erase a paused checkpoint.
    let before = state.model_stream.sequence();
    if let Ok(row) = entry(state).await
        && before.is_ok()
        && state.model_stream.sequence() == before
        && state.task_state(BACKEND, MODEL).is_none()
    {
        let _ = ModelResourceUpdate::state(BACKEND, MODEL, row.resource).publish(app);
    }
}

#[cfg(test)]
mod tests;
