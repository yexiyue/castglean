//! The desktop build pins workers. Vendors supply the runtime archives directly.
#[cfg(windows)]
mod adapter;
mod archive;
pub(crate) mod cache;
mod catalog;
pub(super) mod install;
mod transfer;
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
    cache: std::path::PathBuf,
    installed: std::path::PathBuf,
    paused: Arc<std::sync::atomic::AtomicBool>,
    resumed: Arc<AtomicU64>,
    reused: Arc<AtomicU64>,
    installed_bytes: Arc<AtomicU64>,
    meter: Arc<Mutex<Meter>>,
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
    Verifying,
    Unpacking,
    Checking,
    Applying,
    Removing,
    Pausing,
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
#[derive(Default)]
struct Meter {
    phase: ComponentPhase,
    // Sample network bytes only. A resumed prefix belongs to progress, never to throughput.
    rate: Option<(std::time::Instant, u64, super::progress::RateEstimator)>,
}
impl Job {
    fn meter(&self) -> std::sync::MutexGuard<'_, Meter> {
        self.meter
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
    fn set(&self, phase: ComponentPhase) {
        let mut meter = self.meter();
        meter.phase = phase;
        meter.rate = matches!(phase, ComponentPhase::Download { .. }).then(|| {
            let mut rate = super::progress::RateEstimator::new();
            rate.sample(std::time::Duration::ZERO, 0);
            (
                std::time::Instant::now(),
                self.done.load(Ordering::Relaxed),
                rate,
            )
        });
    }
    fn snapshot(&self) -> (ComponentPhase, Option<f64>) {
        if self.cancel.is_cancelled() {
            return (
                if self.paused.load(Ordering::Relaxed) {
                    ComponentPhase::Pausing
                } else {
                    ComponentPhase::Cancelling
                },
                None,
            );
        }
        let mut meter = self.meter();
        let speed = meter.rate.as_mut().and_then(|(start, base, rate)| {
            rate.sample(start.elapsed(), self.done.load(Ordering::Relaxed) - *base)
                .bytes_per_second
        });
        (meter.phase, speed)
    }

    fn stage(&self) -> &'static str {
        use ComponentPhase::*;
        match self.meter().phase {
            Preparing => "prepare",
            Download {
                part: ComponentPart::Program,
                ..
            } => "program",
            Download {
                part: ComponentPart::Runtime { .. },
                ..
            } => "runtime",
            Download {
                part: ComponentPart::Device,
                ..
            } => "device_data",
            Verifying => "verify",
            Unpacking => "unpack",
            Checking => "check",
            Applying => "apply",
            Removing => "remove",
            Pausing | Cancelling => "stop",
        }
    }
    fn advance(&self, n: u64) {
        if let ComponentPhase::Download { received, .. } = &mut self.meter().phase {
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

    fn cancellable(&self, cancel: bool, pause: bool) -> bool {
        let committing = self
            .committing
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *committing {
            return false;
        }
        if cancel && !self.cancel.is_cancelled() {
            self.paused.store(pause, Ordering::Relaxed);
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
    bytes_per_second: Option<f64>,
}
#[tauri::command]
#[specta::specta]
pub(crate) fn component_progress(
    app: tauri::AppHandle,
    cancel: Option<Accelerator>,
    pause: bool,
) -> Option<ComponentProgress> {
    let state = app.state::<State>();
    let active = state.0.lock().ok()?;
    let (kind, job) = active.as_ref()?;
    let cancellable = job.cancellable(cancel == Some(*kind), pause);
    let (phase, bytes_per_second) = job.snapshot();
    Some(ComponentProgress {
        kind: *kind,
        cancellable,
        phase,
        bytes_per_second,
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
    let job = Job {
        cache: cache::directory(&app, kind),
        installed: catalog::root(&app)
            .map_err(|_| "storage")?
            .join(kind.name()),
        ..Job::default()
    };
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
        Err(_) if job.paused.load(Ordering::Relaxed) => "paused",
        Err(_) if job.cancel.is_cancelled() => "cancelled",
        Err(e) => e
            .downcast_ref::<install::Stage>()
            .map_or("storage", |s| s.0),
    };
    if !remove {
        cache::finish(&job.cache, status);
    }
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
                "component_stage": job.stage(),
                "cache_bytes": job.reused.load(Ordering::Relaxed),
                "resumed_bytes": job.resumed.load(Ordering::Relaxed),
                "installed_reuse_bytes": job.installed_bytes.load(Ordering::Relaxed),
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
    let tmp = tempfile::tempdir()?;
    let job = Job {
        cache: tmp.path().into(),
        ..Job::default()
    };
    for (i, key) in catalog::CUDA_LIBRARIES.iter().enumerate() {
        install::download(
            ComponentPart::Runtime {
                index: i as u32 + 1,
                count: catalog::CUDA_LIBRARIES.len() as u32,
            },
            key,
            &catalog::runtimes()[*key],
            root,
            &job,
        )
        .await?;
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn commit_and_cancel_are_mutually_exclusive() {
    let cancelled = Job::default();
    assert!(!cancelled.cancellable(true, false));
    assert!(cancelled.begin_commit().is_err());
    let committed = Job::default();
    committed.begin_commit().unwrap();
    assert!(!committed.cancellable(true, false));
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
        job.snapshot().0,
        ComponentPhase::Download {
            received: 20,
            total: 80,
            ..
        }
    ));
    assert_eq!(job.done.load(Ordering::Relaxed), 120);
    job.cancellable(true, false);
    job.set(ComponentPhase::Checking);
    assert!(matches!(job.snapshot().0, ComponentPhase::Cancelling));
}
