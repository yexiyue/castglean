use super::CudaStatus;
#[cfg(windows)]
use crate::engine::cuda_runtime::RuntimeAssets;
use crate::engine::{
    EngineState,
    cuda_client::CudaClient,
    cuda_protocol::{BACKEND, Command, MODEL, Outcome},
};
use anyhow::{Context, ensure};
use std::{path::PathBuf, sync::Mutex};
use tauri::Manager;

#[derive(Default)]
pub(crate) struct State {
    status: Mutex<Option<CudaStatus>>,
    operation: tokio::sync::Mutex<()>,
}

impl State {
    fn update_status<T>(&self, update: impl FnOnce(&mut Option<CudaStatus>) -> T) -> T {
        let mut slot = self
            .status
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        update(&mut slot)
    }

    fn status(&self) -> Option<CudaStatus> {
        self.update_status(|status| *status)
    }
}

pub(crate) fn active(app: &tauri::AppHandle) -> bool {
    app.state::<State>().operation.try_lock().is_err()
}

fn root(app: &tauri::AppHandle) -> anyhow::Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?.join("cuda"))
}

fn worker(_app: &tauri::AppHandle) -> anyhow::Result<PathBuf> {
    #[cfg(windows)]
    let path = _app
        .path()
        .resource_dir()?
        .join("engine/taletwill-cuda-worker.exe");
    // Resolve the private helper alongside usr/bin, without trusting APPDIR or PATH.
    #[cfg(target_os = "linux")]
    let path = std::env::current_exe()?
        .parent()
        .filter(|dir| dir.ends_with("bin"))
        .and_then(|bin| bin.parent())
        .context("missing AppImage application directory")?
        .join("libexec/taletwill/taletwill-cuda-worker");
    ensure!(path.is_file(), "CUDA worker is not part of this build");
    Ok(path)
}

fn set(app: &tauri::AppHandle, status: CudaStatus) {
    app.state::<State>()
        .update_status(|slot| *slot = Some(status));
}

pub(crate) fn spawn_status(app: &tauri::AppHandle) -> CudaStatus {
    let state = app.state::<State>();
    if let Some(status) = state.status() {
        return status;
    }
    // Probe the filesystem outside the lock. Only one caller starts inspection.
    let installed = worker(app).is_ok();
    let cached = state.update_status(|slot| {
        if slot.is_some() {
            return *slot;
        }
        if !installed {
            *slot = Some(CudaStatus::Unsupported);
            return *slot;
        }
        *slot = Some(CudaStatus::Checking);
        None
    });
    if let Some(status) = cached {
        return status;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<State>();
        let _operation = state.operation.lock().await;
        if matches!(state.status(), Some(CudaStatus::Checking)) {
            let status = inspect(&app).await.unwrap_or(CudaStatus::Failed);
            set(&app, status);
        }
    });
    CudaStatus::Checking
}

async fn driver_supports_cuda() -> anyhow::Result<()> {
    let devices = crate::tts_routing::hardware::nvidia_smi("driver_version,compute_cap")
        .await
        .context("NVIDIA driver not available")?;
    ensure!(
        devices.lines().any(|line| {
            let Some((driver, capability)) = line.split_once(',') else {
                return false;
            };
            capability.trim() == "12.0"
                && driver
                    .split('.')
                    .next()
                    .and_then(|major| major.trim().parse::<u32>().ok())
                    .is_some_and(|major| major >= 580)
        }),
        "no validated CUDA device or driver"
    );
    Ok(())
}

#[cfg(target_os = "linux")]
fn system_runtime() -> PathBuf {
    PathBuf::from("/usr/local/cuda-13.0/lib64")
}

async fn inspect(app: &tauri::AppHandle) -> anyhow::Result<CudaStatus> {
    if driver_supports_cuda().await.is_err() {
        return Ok(CudaStatus::DriverUnavailable);
    }
    let root = root(app)?;
    #[cfg(windows)]
    let runtime = {
        let assets = RuntimeAssets::pinned()?;
        let runtime = root.join(&assets.version);
        if assets.verify_installed(runtime.clone()).await.is_err() {
            return Ok(CudaStatus::NeedsDownload {
                total: assets.download_size().try_into()?,
            });
        }
        runtime
    };
    #[cfg(target_os = "linux")]
    let runtime = system_runtime();
    let enabled = tokio::fs::metadata(root.join("enabled"))
        .await
        .is_ok_and(|metadata| metadata.is_file());
    if enabled || cfg!(target_os = "linux") {
        probe(app, runtime).await?;
    }
    Ok(CudaStatus::Ready { enabled })
}

async fn start(app: &tauri::AppHandle, runtime: PathBuf) -> anyhow::Result<CudaClient> {
    let scratch = crate::storage::cache(app).join("cuda-worker");
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let binary = worker(&app)?;
        CudaClient::start(&binary, &runtime, &scratch)
    })
    .await?
}

async fn probe(app: &tauri::AppHandle, runtime: PathBuf) -> anyhow::Result<()> {
    let mut client = start(app, runtime).await?;
    let available = matches!(client.request(Command::Probe).await?, Outcome::Available);
    client.terminate().await?;
    ensure!(
        available,
        "CUDA worker could not initialize a compatible GPU"
    );
    Ok(())
}

pub(super) enum Preference {
    Enable,
    Disable,
}

pub(super) async fn set_preference(
    app: &tauri::AppHandle,
    action: Preference,
) -> anyhow::Result<()> {
    let install_gate = app.state::<crate::desktop_updates::InstallGate>();
    let _gate = crate::desktop_updates::admit(install_gate.inner())
        .map_err(|()| anyhow::anyhow!("app update in progress"))?;
    let state = app.state::<State>();
    let _operation = state
        .operation
        .try_lock()
        .context("CUDA preparation already active")?;
    let app_for_worker = app.clone();
    tokio::task::spawn_blocking(move || worker(&app_for_worker)).await??;
    let root = root(app)?;
    let preference = root.join("enabled");
    if matches!(action, Preference::Disable) {
        match tokio::fs::remove_file(preference).await {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        set(app, inspect(app).await.unwrap_or(CudaStatus::Failed));
        return Ok(());
    }
    let result: anyhow::Result<()> = async {
        if driver_supports_cuda().await.is_err() {
            set(app, CudaStatus::DriverUnavailable);
            anyhow::bail!("no compatible NVIDIA device or driver");
        }
        #[cfg(target_os = "linux")]
        let runtime = system_runtime();
        #[cfg(windows)]
        let runtime = {
            let assets = RuntimeAssets::pinned()?;
            let total = assets.download_size().try_into()?;
            set(app, CudaStatus::Downloading { received: 0, total });
            assets
                .prepare(&root, |received| {
                    set(
                        app,
                        CudaStatus::Downloading {
                            received: received as u32,
                            total,
                        },
                    );
                })
                .await?
        };
        probe(app, runtime).await?;
        tokio::fs::write(preference, b"1\n").await?;
        set(app, CudaStatus::Ready { enabled: true });
        Ok(())
    }
    .await;
    if result.is_err() && !matches!(state.status(), Some(CudaStatus::DriverUnavailable)) {
        set(app, CudaStatus::Failed);
    }
    result
}

pub(crate) fn preferred(app: &tauri::AppHandle, backend: &str, model: &str) -> bool {
    matches!(
        model_status(app, backend, model),
        CudaStatus::Ready { enabled: true }
    )
}

pub(crate) fn ready(app: &tauri::AppHandle, backend: &str, model: &str) -> bool {
    matches!(model_status(app, backend, model), CudaStatus::Ready { .. })
}

fn model_status(app: &tauri::AppHandle, backend: &str, model: &str) -> CudaStatus {
    if (backend, model) == (BACKEND, MODEL) {
        spawn_status(app)
    } else {
        CudaStatus::Unsupported
    }
}

pub(crate) async fn load(app: &tauri::AppHandle, model: &str) -> anyhow::Result<CudaClient> {
    #[cfg(target_os = "linux")]
    let runtime = system_runtime();
    #[cfg(windows)]
    let runtime = {
        let assets = RuntimeAssets::pinned()?;
        let runtime = root(app)?.join(&assets.version);
        if let Err(error) = assets.verify_installed(runtime.clone()).await {
            let state = app.state::<State>();
            state.update_status(|slot| {
                if matches!(slot, Some(CudaStatus::Ready { .. })) {
                    *slot = None;
                }
            });
            return Err(error.context("CUDA runtime unavailable"));
        }
        runtime
    };
    let mut client = start(app, runtime).await?;
    let hub_cache = app.state::<EngineState>().download_config()?.cache_dir;
    let command = Command::Load {
        model: model.to_owned(),
        hub_cache,
    };
    ensure!(
        matches!(client.request(command).await?, Outcome::Loaded),
        "CUDA model load failed"
    );
    Ok(client)
}
