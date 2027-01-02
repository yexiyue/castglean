//! The desktop build pins workers. Vendors supply the runtime archives directly.
mod archive;
mod catalog;
mod install;
pub(crate) use install::recover;

use anyhow::ensure;
use serde::Serialize;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicU64, Ordering},
};
use tauri::Manager;
use tokio_util::sync::CancellationToken;

pub(crate) use catalog::Accelerator;
#[cfg(windows)]
pub(crate) use catalog::bin;
pub(crate) use catalog::{ComponentOffer, offers};

#[derive(Default, Clone)]
struct Job {
    phase: Arc<Mutex<ComponentPhase>>,
    cancel: CancellationToken,
    done: Arc<AtomicU64>,
    committing: Arc<Mutex<bool>>,
}
#[derive(Default, Clone, Copy, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ComponentPhase {
    #[default]
    Preparing,
    Download {
        part: ComponentPart,
        #[specta(type=f64)]
        received: u64,
        #[specta(type=f64)]
        total: u64,
    },
    Unpacking,
    Checking,
    Applying,
    Removing,
    Cancelling,
}
#[derive(Clone, Copy, Serialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum ComponentPart {
    Program,
    Runtime {
        index: u32,
        count: u32,
    },
    #[cfg_attr(not(windows), allow(dead_code))]
    Device,
}
impl Job {
    fn set(&self, phase: ComponentPhase) {
        *self
            .phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = phase;
    }
    fn snapshot(&self) -> ComponentPhase {
        if self.cancel.is_cancelled() {
            return ComponentPhase::Cancelling;
        }
        *self
            .phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn advance(&self, n: u64) {
        if let ComponentPhase::Download { received, .. } = &mut *self
            .phase
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
        {
            *received += n;
        }
        self.done.fetch_add(n, Ordering::Relaxed);
    }
    fn begin_commit(&self) -> anyhow::Result<()> {
        let mut committing = self
            .committing
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        self.check()?;
        *committing = true;
        Ok(())
    }

    fn cancellable(&self, cancel: bool) -> bool {
        let committing = self
            .committing
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *committing {
            return false;
        }
        if cancel {
            self.cancel.cancel();
        }
        !self.cancel.is_cancelled()
    }

    fn check(&self) -> anyhow::Result<()> {
        ensure!(!self.cancel.is_cancelled(), "cancelled");
        Ok(())
    }
}
#[derive(Default)]
pub(crate) struct State(Mutex<Option<(Accelerator, Job)>>);
#[derive(Clone, Serialize, specta::Type)]
pub(crate) struct ComponentProgress {
    kind: Accelerator,
    phase: ComponentPhase,
    cancellable: bool,
}
#[tauri::command]
#[specta::specta]
pub(crate) fn component_progress(app: tauri::AppHandle, cancel: bool) -> Option<ComponentProgress> {
    let state = app.state::<State>();
    let active = state.0.lock().ok()?;
    let (kind, job) = active.as_ref()?;
    Some(ComponentProgress {
        kind: *kind,

        cancellable: job.cancellable(cancel),
        phase: job.snapshot(),
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn manage_component(
    app: tauri::AppHandle,
    kind: Accelerator,
    remove: bool,
) -> Result<(), String> {
    if !cfg!(windows) {
        return Err("unsupported".into());
    }
    let state = app.state::<State>();
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _permit = crate::desktop_updates::admit(gate.inner()).map_err(|_| "busy")?;
    let job = Job::default();
    {
        let mut active = state.0.lock().map_err(|_| "busy")?;
        if active.is_some() {
            return Err("busy".into());
        }
        *active = Some((kind, job.clone()));
    }
    let epoch = crate::telemetry::analytics_epoch(&app);
    let started = std::time::Instant::now();
    let result = install::change(&app, kind, remove, &job).await;
    let status = match &result {
        Ok(_) => "success",
        Err(_) if job.cancel.is_cancelled() => "cancelled",
        Err(e) => e
            .downcast_ref::<install::Stage>()
            .map_or("storage", |s| s.0),
    };
    if let Some(epoch) = epoch {
        crate::telemetry::capture_owned(
            &app,
            &epoch,
            "inference_component_result",
            serde_json::json!({
                "component": kind,
                "action": if remove { "remove" } else { "install" },
                "status": status,
                "elapsed_ms": started.elapsed().as_millis(),
                "download_bytes": job.done.load(Ordering::Relaxed),
                "engine_rev": if kind == Accelerator::Rocm { env!("SDK_REV") } else { env!("CUDA_REV") }
            }),
        );
    }
    if result.is_ok() {
        job.set(ComponentPhase::Checking);
        let _ = super::acceleration::inference_acceleration(
            app.clone(),
            super::acceleration::AccelerationAction::Recheck,
        )
        .await;
    }
    *state.0.lock().map_err(|_| "busy")? = None;
    result.map_err(|_| status.to_owned())
}

#[cfg(all(windows, test))]
pub(crate) async fn prepare_cuda_test_runtime(root: &std::path::Path) -> anyhow::Result<()> {
    let job = Job::default();
    for key in catalog::CUDA_LIBRARIES {
        archive::fetch(key, &catalog::runtimes()[*key], root, &job).await?;
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn commit_and_cancel_are_mutually_exclusive() {
    let cancelled = Job::default();
    assert!(!cancelled.cancellable(true));
    assert!(cancelled.begin_commit().is_err());
    let committed = Job::default();
    committed.begin_commit().unwrap();
    assert!(!committed.cancellable(true));
    assert!(!committed.cancel.is_cancelled());
}

#[cfg(test)]
#[test]
fn file_progress_is_separate_from_total_traffic() {
    let job = Job::default();
    job.advance(100);
    job.set(ComponentPhase::Download {
        part: ComponentPart::Runtime { index: 1, count: 2 },
        received: 0,
        total: 80,
    });
    job.advance(20);
    assert!(matches!(
        job.snapshot(),
        ComponentPhase::Download {
            received: 20,
            total: 80,
            ..
        }
    ));
    assert_eq!(job.done.load(Ordering::Relaxed), 120);
    job.cancellable(true);
    job.set(ComponentPhase::Checking);
    assert!(matches!(job.snapshot(), ComponentPhase::Cancelling));
}
