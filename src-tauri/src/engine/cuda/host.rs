use super::runtime::{self, Worker};
use super::{
    CudaStatus, CudnnStatus,
    diagnostics::{Diagnostics, Fault},
    driver::{self, Gpu},
};
use crate::engine::cuda_client::{CudaClient, GpuSession};
use anyhow::{Context, ensure};
use std::{path::PathBuf, sync::Mutex};
use talechime::isolated::{Command, ModelKey, Outcome};
use tauri::Manager;

#[derive(Clone)]
struct Launch {
    gpu: Gpu,
    binary: PathBuf,
    runtime: Vec<PathBuf>,
}

struct Catalog {
    launch: Launch,
    models: Vec<ModelKey>,
}

struct Snapshot {
    status: CudaStatus,
    catalogs: Vec<Catalog>,
}

impl Snapshot {
    fn unavailable(status: CudaStatus) -> Self {
        Self {
            status,
            catalogs: vec![],
        }
    }

    fn route(&self, backend: &str, model: &str) -> Option<&Launch> {
        self.catalogs
            .iter()
            .find(|catalog| {
                catalog
                    .models
                    .iter()
                    .any(|key| key.backend == backend && key.model == model)
            })
            .map(|catalog| &catalog.launch)
    }

    fn set_enabled(&mut self, value: bool) {
        if let CudaStatus::Ready { enabled, .. } = &mut self.status {
            *enabled = value;
        }
    }
}

#[derive(Default)]
pub(crate) struct State {
    snapshot: Mutex<Option<Snapshot>>,
    operation: tokio::sync::Mutex<()>,
}

impl State {
    fn snapshot(&self) -> std::sync::MutexGuard<'_, Option<Snapshot>> {
        self.snapshot
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

pub(crate) fn active(app: &tauri::AppHandle) -> bool {
    app.state::<State>().operation.try_lock().is_err()
}

fn preference(app: &tauri::AppHandle) -> anyhow::Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?.join("cuda-enabled"))
}

fn worker_dir(_app: &tauri::AppHandle) -> anyhow::Result<PathBuf> {
    #[cfg(windows)]
    let path = _app.path().resource_dir()?.join("engine");
    #[cfg(not(windows))]
    let path = std::env::current_exe()?
        .parent()
        .filter(|dir| dir.ends_with("bin"))
        .and_then(|bin| bin.parent())
        .context("missing AppImage application directory")?
        .join("libexec/taletwill");
    Ok(path)
}

async fn start(app: &tauri::AppHandle, launch: Launch) -> anyhow::Result<CudaClient> {
    let scratch = crate::storage::cache(app).join("cuda-worker");
    tokio::task::spawn_blocking(move || {
        CudaClient::start(&launch.binary, &launch.runtime, &scratch, &launch.gpu.uuid)
    })
    .await?
    .context(Fault::new("worker", "start_failed"))
}

async fn probe(app: &tauri::AppHandle, launch: Launch) -> anyhow::Result<Catalog> {
    let mut client = start(app, launch.clone()).await?;
    let result = client.request(Command::Probe).await;
    let stopped = client.close().await;
    let Outcome::Available { models } = result? else {
        anyhow::bail!(Fault::new("probe", "unexpected_reply"));
    };
    stopped.context(Fault::new("worker", "termination_failed"))?;
    ensure!(!models.is_empty(), Fault::new("probe", "empty_catalog"));
    Ok(Catalog { launch, models })
}

// Keep a single concrete future type so a probe borrowing the app can be
// awaited in a Send Tauri command without borrowing the callback itself.
async fn first_ready<T, U, F: Future<Output = anyhow::Result<U>> + Send>(
    candidates: Vec<T>,
    mut check: impl FnMut(T) -> F,
) -> anyhow::Result<Option<U>> {
    let mut last = Ok(None);
    for candidate in candidates {
        match check(candidate).await {
            Ok(value) => return Ok(Some(value)),
            Err(error) => last = Err(error),
        }
    }
    last
}

async fn inspect(app: &tauri::AppHandle, facts: &mut Diagnostics) -> anyhow::Result<Snapshot> {
    let gpu = driver::detect(facts).await?;
    let dir = worker_dir(app).context(Fault::new("worker", "lookup_failed"))?;
    let binary = dir.join(Worker::Cuda.name(&gpu.target));
    let (base, extra) = tokio::task::spawn_blocking(move || {
        let cuda = runtime::cuda().context(Fault::new("runtime", "missing"))?;
        let extra = runtime::cudnn(&cuda)
            .into_iter()
            .map(|lib| Launch {
                binary: dir.join(Worker::Cudnn.name(&gpu.target)),
                gpu: gpu.clone(),
                runtime: vec![lib, cuda.clone()],
            })
            .collect::<Vec<_>>();
        Ok::<_, anyhow::Error>((
            Launch {
                gpu,
                binary,
                runtime: vec![cuda],
            },
            extra,
        ))
    })
    .await??;
    let started = std::time::Instant::now();
    let base = probe(app, base).await;
    let base_elapsed = started.elapsed();
    facts.probe_succeeded = Some(base.is_ok());
    let mut catalogs = Vec::new();
    let started = std::time::Instant::now();
    let cudnn = match first_ready(extra, |launch| probe(app, launch)).await {
        Ok(Some(catalog)) => {
            catalogs.push(catalog);
            CudnnStatus::Ready
        }
        Ok(None) => CudnnStatus::Missing,
        Err(error) => {
            let fault = Fault::classify(&error);
            let error = error.context(Fault {
                stage: "cudnn",
                ..fault
            });
            let optional = Diagnostics {
                driver_major: facts.driver_major,
                driver_minor: facts.driver_minor,
                probe_succeeded: Some(false),
            };
            super::report_failure(app, &optional, None, started.elapsed(), &error);
            CudnnStatus::Failed
        }
    };
    match base {
        Ok(catalog) => catalogs.push(catalog),
        Err(error) if catalogs.is_empty() => return Err(error),
        Err(error) => super::report_failure(app, facts, None, base_elapsed, &error),
    }
    let enabled = tokio::fs::try_exists(preference(app)?).await?;
    Ok(Snapshot {
        status: CudaStatus::Ready { enabled, cudnn },
        catalogs,
    })
}

fn failure_status(error: &anyhow::Error) -> CudaStatus {
    let fault = Fault::classify(error);
    match (fault.stage, fault.reason) {
        ("driver", "unsupported_capability") => CudaStatus::UnsupportedGpu,
        ("driver", "driver_too_old") => CudaStatus::DriverTooOld,
        ("driver", _) => CudaStatus::DetectionFailed,
        ("runtime", "missing") => CudaStatus::RuntimeMissing,
        ("worker", "lookup_failed") => CudaStatus::Unsupported,
        _ => CudaStatus::Failed,
    }
}

async fn check(app: &tauri::AppHandle, force: bool) -> CudaStatus {
    let state = app.state::<State>();
    let _operation = state.operation.lock().await;
    if !force && let Some(current) = state.snapshot().as_ref() {
        return current.status;
    }
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let Ok(_permit) = crate::desktop_updates::admit(gate.inner()) else {
        return CudaStatus::Failed;
    };
    let started = std::time::Instant::now();
    let mut facts = Diagnostics::default();
    let snapshot = match inspect(app, &mut facts).await {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let status = failure_status(&error);
            if matches!(status, CudaStatus::Failed) {
                super::report_failure(app, &facts, None, started.elapsed(), &error);
            }
            Snapshot::unavailable(status)
        }
    };
    let status = snapshot.status;
    *state.snapshot() = Some(snapshot);
    status
}

pub(crate) async fn refresh(app: &tauri::AppHandle) -> CudaStatus {
    check(app, true).await
}

pub(crate) async fn ensure_checked(app: &tauri::AppHandle) {
    let Some(state) = app.try_state::<State>() else {
        return;
    };
    if state.snapshot().is_some() {
        return;
    }
    let Ok(path) = preference(app) else { return };
    if !tokio::fs::try_exists(path).await.unwrap_or(false) {
        return;
    }
    check(app, false).await;
}

pub(super) async fn set_preference(
    app: &tauri::AppHandle,
    enabled: bool,
    facts: &mut Diagnostics,
) -> anyhow::Result<CudaStatus> {
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _gate = crate::desktop_updates::admit(gate.inner())
        .map_err(|()| anyhow::anyhow!(Fault::new("admission", "update_in_progress")))?;
    let state = app.state::<State>();
    let _operation = state.operation.lock().await;
    let path = preference(app)?;
    if enabled {
        let mut next = inspect(app, facts).await.inspect_err(|e| {
            *state.snapshot() = Some(Snapshot::unavailable(failure_status(e)));
        })?;
        tokio::fs::create_dir_all(app.path().app_local_data_dir()?).await?;
        tokio::fs::write(&path, b"1\n")
            .await
            .context(Fault::new("preference", "write_failed"))?;
        next.set_enabled(enabled);
        *state.snapshot() = Some(next);
    } else {
        match tokio::fs::remove_file(&path).await {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                return Err(e).context(Fault::new("preference", "remove_failed"));
            }
            _ => {}
        }
        if let Some(current) = state.snapshot().as_mut() {
            current.set_enabled(enabled);
        }
    }
    crate::tts_routing::preferences_changed(app);
    Ok(state
        .snapshot()
        .as_ref()
        .map_or(CudaStatus::Unsupported, |s| s.status))
}

pub(crate) fn vram(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    frozen: bool,
) -> Option<u64> {
    let state = app.try_state::<State>()?;
    let guard = state.snapshot();
    let s = guard.as_ref()?;
    if !frozen && !matches!(s.status, CudaStatus::Ready { enabled: true, .. }) {
        return None;
    }
    Some(s.route(backend, model)?.gpu.vram_mib << 20)
}

pub(crate) async fn load(
    app: &tauri::AppHandle,
    registry: &talechime::Registry,
    voices: &std::path::Path,
    backend: &str,
    model: &str,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> anyhow::Result<GpuSession> {
    let launch = app
        .state::<State>()
        .snapshot()
        .as_ref()
        .and_then(|s| s.route(backend, model))
        .cloned()
        .context(Fault::new("load", "device_unavailable"))?;
    let key = ModelKey::resolve(registry, backend, model)?;
    let hub_cache = registry.downloads().cache_dir().to_owned();
    let readback =
        backend == "moss" && model == "nano-candle" && crate::engine::asr_available(&hub_cache);
    start(app, launch)
        .await?
        .load(key, hub_cache, voices, readback, cancel)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    #[ignore = "requires installed workers, system CUDA and a prepared preset model"]
    async fn installed_cuda_worker_synthesizes() -> anyhow::Result<()> {
        let backend =
            std::env::var("TALETWILL_CUDA_TEST_BACKEND").unwrap_or_else(|_| "kokoro".into());
        let model =
            std::env::var("TALETWILL_CUDA_TEST_MODEL").unwrap_or_else(|_| "1.1-zh-g2pw".into());
        smoke(Worker::Cuda, &backend, &model).await
    }

    #[tokio::test]
    #[ignore = "requires installed workers, CUDA, cuDNN, IndexTTS and a test reference"]
    async fn installed_cudnn_worker_clones_indextts() -> anyhow::Result<()> {
        smoke(Worker::Cudnn, "indextts", "2.5").await
    }

    async fn smoke(kind: Worker, backend: &str, model: &str) -> anyhow::Result<()> {
        use crate::engine::{RenderEngine, SynthVoice, SynthesisMode};
        let gpu = driver::detect(&mut Diagnostics::default()).await?;
        let cuda = runtime::cuda().context("system CUDA")?;
        let dir =
            PathBuf::from(std::env::var_os("TALETWILL_CUDA_TEST_DIR").context("worker directory")?);
        let hub_cache =
            PathBuf::from(std::env::var_os("TALETWILL_CUDA_TEST_CACHE").context("Hub cache")?)
                .canonicalize()?;
        let root = tempfile::tempdir()?;
        let voices = root.path().join("voices");
        std::fs::create_dir_all(&voices)?;
        let mut paths = vec![cuda];
        let (voice, reference) = match kind {
            Worker::Cuda => (
                std::env::var("TALETWILL_CUDA_TEST_VOICE").unwrap_or_else(|_| "zf_001".into()),
                None,
            ),
            Worker::Cudnn => {
                paths.push(
                    runtime::cudnn(&paths[0])
                        .into_iter()
                        .next()
                        .context("system cuDNN")?,
                );
                let wav = std::fs::read(
                    std::env::var_os("INDEXTTS_REFERENCE_WAV").context("reference WAV")?,
                )?;
                let asset = talechime::VoiceLibrary::open(&voices)?.create(
                    "test-voice",
                    "test",
                    &wav,
                    "test reference",
                    None,
                    talechime::VoiceSource::Imported,
                )?;
                let candidate = talechime::VoiceLibrary::open(&voices)?
                    .load_reference(asset.id(), asset.fingerprint())?;
                (asset.id().to_owned(), Some(candidate))
            }
        };
        let mut client = CudaClient::start(
            &dir.join(kind.name(&gpu.target)),
            &paths,
            root.path(),
            &gpu.uuid,
        )?;
        let Outcome::Available { models } = client.request(Command::Probe).await? else {
            anyhow::bail!("expected model catalog");
        };
        let registry = talechime::Registry::new(Some(root.path().join("data")))?;
        let key = ModelKey::resolve(&registry, backend, model)?;
        assert!(models.contains(&key));
        let (_tx, mut cancel) = tokio::sync::watch::channel(false);
        let mut session = client
            .load(key, hub_cache, &voices, false, &mut cancel)
            .await?;
        let mut engine = RenderEngine::Cuda(&mut session);
        let voice = if let Some(reference) = reference {
            engine.install(&reference, &mut cancel).await?
        } else {
            voice
        };
        let pcm = SynthVoice::Direct(voice)
            .synthesize(
                &mut engine,
                "春天来了，院子里的花开了。",
                None,
                Default::default(),
                SynthesisMode::Planned,
                &mut cancel,
            )
            .await?;
        assert_eq!(pcm.channels, 1);
        if matches!(kind, Worker::Cudnn) {
            assert_eq!(pcm.sample_rate, 22_050);
        }
        assert!(pcm.samples.iter().any(|value| value.abs() > 0.001));
        session.close().await?;
        Ok(())
    }

    #[test]
    fn reason_and_admission_are_model_specific() {
        for (stage, reason, kind) in [
            ("driver", "query_failed", "detection_failed"),
            ("driver", "unsupported_capability", "unsupported_gpu"),
            ("driver", "driver_too_old", "driver_too_old"),
            ("runtime", "missing", "runtime_missing"),
            ("probe", "device_unavailable", "failed"),
        ] {
            let status = failure_status(&anyhow::anyhow!(Fault::new(stage, reason)));
            assert_eq!(serde_json::to_value(status).unwrap()["kind"], kind);
        }
    }

    #[test]
    fn cuda_checks_can_run_in_send_commands() {
        fn assert_send(_: impl Future + Send + 'static) {}
        let _check = |app: tauri::AppHandle| {
            assert_send(async move {
                ensure_checked(&app).await;
                refresh(&app).await;
            });
        };
    }

    #[tokio::test]
    async fn retries_other_installs_after_probe_failure() -> anyhow::Result<()> {
        async fn check(v: u32) -> anyhow::Result<u32> {
            ensure!(v < 3);
            Ok(v)
        }
        assert_eq!(first_ready(vec![4, 3, 2, 1], check).await?, Some(2));
        assert!(first_ready(vec![4, 3], check).await.is_err());
        assert!(first_ready(vec![], check).await?.is_none());
        Ok(())
    }

    #[test]
    fn each_model_uses_its_own_probed_worker() {
        let catalog = |kind: Worker, backend: &str, model: &str| Catalog {
            launch: Launch {
                gpu: driver::select(
                    &mut Diagnostics::default(),
                    Some("590.1, 8.9, GPU-a, 12288, Test"),
                )
                .unwrap(),
                binary: kind.name("86").into(),
                runtime: vec![],
            },
            models: vec![ModelKey {
                backend: backend.into(),
                model: model.into(),
                revision: "test".into(),
                text_revision: "test".into(),
            }],
        };
        let mut snapshot = Snapshot {
            status: CudaStatus::Ready {
                enabled: true,
                cudnn: CudnnStatus::Missing,
            },
            catalogs: vec![
                catalog(Worker::Cuda, "qwen", "1.7b-base"),
                catalog(Worker::Cuda, "moss", "realtime-1.7b"),
                catalog(Worker::Cuda, "omnivoice", "0.6b"),
            ],
        };
        assert!(snapshot.route("qwen", "different").is_none());
        for (backend, model) in [("moss", "realtime-1.7b"), ("omnivoice", "0.6b")] {
            assert_eq!(
                snapshot.route(backend, model).unwrap().binary,
                PathBuf::from(Worker::Cuda.name("86"))
            );
        }
        assert!(snapshot.route("indextts", "2.5").is_none());
        snapshot
            .catalogs
            .push(catalog(Worker::Cudnn, "indextts", "2.5"));
        snapshot.status = CudaStatus::Ready {
            enabled: true,
            cudnn: CudnnStatus::Ready,
        };
        snapshot.set_enabled(false);
        // A frozen CUDA job still needs the exact model route after disabling new jobs.
        assert!(matches!(
            snapshot.status,
            CudaStatus::Ready {
                enabled: false,
                cudnn: CudnnStatus::Ready
            }
        ));
        for (backend, model, worker) in [
            ("qwen", "1.7b-base", Worker::Cuda),
            ("moss", "realtime-1.7b", Worker::Cuda),
            ("omnivoice", "0.6b", Worker::Cuda),
            ("indextts", "2.5", Worker::Cudnn),
        ] {
            assert_eq!(
                snapshot.route(backend, model).unwrap().binary,
                PathBuf::from(worker.name("86"))
            );
        }
    }
}
