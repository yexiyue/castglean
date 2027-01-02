use super::runtime::{self, Worker};
use super::{
    CudaStatus, CudnnStatus,
    diagnostics::{Diagnostics, Fault},
    driver::{self, Gpu},
};
use crate::engine::gpu_client::{GpuClient, GpuSession};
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

#[cfg(not(windows))]
fn worker_dir() -> anyhow::Result<PathBuf> {
    let path = std::env::current_exe()?
        .parent()
        .filter(|dir| dir.ends_with("bin"))
        .and_then(|bin| bin.parent())
        .context("missing AppImage application directory")?
        .join("libexec/taletwill");
    Ok(path)
}

async fn start(app: &tauri::AppHandle, launch: Launch) -> anyhow::Result<GpuClient> {
    let scratch = crate::storage::cache(app).join("cuda-worker");
    tokio::task::spawn_blocking(move || {
        GpuClient::start(&launch.binary, &launch.runtime, &scratch, &launch.gpu.uuid)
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

#[cfg(windows)]
use crate::engine::components::{self, Accelerator};

#[cfg(windows)]
pub(crate) async fn validate(
    app: &tauri::AppHandle,
    kind: Accelerator,
    bin: PathBuf,
) -> anyhow::Result<()> {
    let gpu = driver::detect(&mut Diagnostics::default()).await?;
    let (base, extra) = launches(app, gpu, Some((kind, bin)))?;
    if kind == Accelerator::Cuda {
        probe(app, base).await?;
    } else {
        first_ready(extra, |launch| probe(app, launch))
            .await?
            .context("cuDNN unavailable")?;
    }
    Ok(())
}

#[cfg(windows)]
fn launches(
    app: &tauri::AppHandle,
    gpu: Gpu,
    staged: Option<(Accelerator, PathBuf)>,
) -> anyhow::Result<(Launch, Vec<Launch>)> {
    let directory = |kind| {
        staged
            .as_ref()
            .filter(|(k, _)| *k == kind)
            .map(|(_, p)| p.clone())
            .or_else(|| components::bin(app, kind, &gpu.target))
    };
    let dir = directory(Accelerator::Cuda).context(Fault::new("runtime", "missing"))?;
    let cuda = if dir.join("cudart64_13.dll").is_file() {
        dir.clone()
    } else {
        runtime::cuda().context(Fault::new("runtime", "missing"))?
    };
    let mut extra = Vec::new();
    if let Some(dnn) = directory(Accelerator::Cudnn) {
        let libs = if dnn.join("cudnn64_9.dll").is_file() {
            vec![dnn.clone()]
        } else {
            runtime::cudnn(&cuda)
        };
        for lib in libs {
            extra.push(Launch {
                binary: dnn.join(Worker::Cudnn.name(&gpu.target)),
                gpu: gpu.clone(),
                runtime: vec![lib, cuda.clone()],
            })
        }
    }
    Ok((
        Launch {
            binary: dir.join(Worker::Cuda.name(&gpu.target)),
            gpu,
            runtime: vec![cuda],
        },
        extra,
    ))
}

async fn inspect(app: &tauri::AppHandle, facts: &mut Diagnostics) -> anyhow::Result<Snapshot> {
    let gpu = driver::detect(facts).await?;
    #[cfg(windows)]
    let (base, extra) = {
        let handle = app.clone();
        tokio::task::spawn_blocking(move || launches(&handle, gpu, None)).await??
    };
    #[cfg(not(windows))]
    let (base, extra) = tokio::task::spawn_blocking(move || {
        let dir = worker_dir().context(Fault::new("worker", "lookup_failed"))?;
        let cuda = runtime::cuda().context(Fault::new("runtime", "missing"))?;
        let extra = runtime::cudnn(&cuda)
            .into_iter()
            .map(|lib| Launch {
                binary: dir.join(Worker::Cudnn.name(&gpu.target)),
                gpu: gpu.clone(),
                runtime: vec![lib, cuda.clone()],
            })
            .collect();
        Ok::<_, anyhow::Error>((
            Launch {
                binary: dir.join(Worker::Cuda.name(&gpu.target)),
                gpu,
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
    Ok(Snapshot {
        status: CudaStatus::Ready { cudnn },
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

pub(crate) async fn refresh(app: &tauri::AppHandle) -> CudaStatus {
    let state = app.state::<State>();
    let _operation = state.operation.lock().await;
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

pub(crate) fn vram(
    app: &tauri::AppHandle,
    backend: &str,
    model: &str,
    frozen: bool,
) -> Option<u64> {
    let state = app.try_state::<State>()?;
    let guard = state.snapshot();
    let s = guard.as_ref()?;
    if !frozen && !matches!(s.status, CudaStatus::Ready { .. }) {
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

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires Windows GPU and TALETWILL_CUDA_TEST_DIR"]
    async fn private_worker_probe() -> anyhow::Result<()> {
        let gpu = driver::detect(&mut Diagnostics::default()).await?;
        let dir =
            PathBuf::from(std::env::var_os("TALETWILL_CUDA_TEST_DIR").context("worker directory")?);
        let root = tempfile::tempdir()?;
        let bin = root.path().join("bin");
        std::fs::create_dir(&bin)?;
        let runtime = if std::env::var_os("TALETWILL_TEST_DOWNLOAD_CUDA").is_some() {
            components::prepare_cuda_test_runtime(root.path()).await?;
            bin.clone()
        } else {
            runtime::cuda().context("system CUDA")?
        };
        let binary = bin.join(Worker::Cuda.name(&gpu.target));
        std::fs::copy(dir.join(Worker::Cuda.name(&gpu.target)), &binary)?;
        let mut client = GpuClient::start(&binary, &[runtime], root.path(), &gpu.uuid)?;
        let outcome = client.request(Command::Probe).await;
        client.close().await?;
        ensure!(matches!(outcome?, Outcome::Available { models } if !models.is_empty()));
        Ok(())
    }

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
        let mut client = GpuClient::start(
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
        let mut engine = RenderEngine::Isolated(&mut session);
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
            cudnn: CudnnStatus::Ready,
        };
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
