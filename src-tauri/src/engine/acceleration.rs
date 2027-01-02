//! One host preference for speech. Device checks are session-local, never persisted.
use super::{InferenceDevice as Device, cuda::CudaStatus, rocm::RocmStatus};
use std::sync::Mutex;
use tauri::Manager;

#[derive(Default)]
pub(crate) struct State {
    gate: tokio::sync::Mutex<()>,
    current: Mutex<Option<Acceleration>>,
}

#[derive(Clone, serde::Serialize, specta::Type)]
pub(crate) struct Acceleration {
    preference: Option<Device>,
    selected: Device,
    available: Vec<Device>,
    components: Option<Vec<super::components::ComponentOffer>>,
    cuda: CudaStatus,
    rocm: RocmStatus,
    vulkan: Check,
    metal: Check,
}

#[derive(Clone, Copy, PartialEq, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
enum Check {
    Unsupported,
    Passed,
    Failed,
    Timeout,
}

#[derive(serde::Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum AccelerationAction {
    Read,
    Recheck,
    Set { device: Option<Device> },
}

async fn probe(name: &str, supported: bool) -> Check {
    if !supported || cfg!(test) {
        return Check::Unsupported;
    }
    let Ok(binary) = std::env::current_exe() else {
        return Check::Failed;
    };
    run_probe(tokio::process::Command::new(binary), name).await
}

async fn run_probe(mut cmd: tokio::process::Command, name: &str) -> Check {
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.args(["--taletwill-device-check", name])
        .kill_on_drop(true)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    match tokio::time::timeout(std::time::Duration::from_secs(15), cmd.status()).await {
        Ok(Ok(status)) if status.success() => Check::Passed,
        Err(_) => Check::Timeout,
        _ => Check::Failed,
    }
}

fn choose(pref: Option<Device>, available: &[Device]) -> Option<Device> {
    match pref {
        Some(d) if available.contains(&d) => Some(d),
        Some(_) => available.contains(&Device::Cpu).then_some(Device::Cpu),
        None => available.first().copied(),
    }
}

impl Acceleration {
    fn fallback(&self) -> Option<&'static str> {
        if let Some(d) = self.preference {
            return (self.selected != d).then_some("manual_unavailable");
        }
        match self.selected {
            Device::Cpu => Some(match self.vulkan {
                Check::Timeout => "vulkan_timeout",
                Check::Failed => "vulkan_failed",
                _ => "no_acceleration",
            }),
            Device::Vulkan => Some("native_unavailable"),
            _ => None,
        }
    }
}

fn current(app: &tauri::AppHandle) -> Option<Acceleration> {
    app.try_state::<State>()?.current.lock().ok()?.clone()
}

pub(crate) fn preference(app: &tauri::AppHandle) -> Option<Device> {
    current(app)?.preference
}

pub(crate) fn usable(app: &tauri::AppHandle, device: Device) -> bool {
    device == Device::Cpu || current(app).is_some_and(|s| s.available.contains(&device))
}

pub(crate) fn devices(app: &tauri::AppHandle, entry: &super::ModelEntry) -> Vec<Device> {
    let Some(state) = current(app) else {
        return entry
            .available_devices
            .iter()
            .copied()
            .filter(|d| *d == Device::Cpu)
            .collect();
    };
    let mut devices: Vec<_> = state
        .available
        .into_iter()
        .filter(|d| match d {
            Device::Cuda => {
                crate::tts_routing::policy::cuda_available(app, &entry.backend, &entry.model, false)
            }
            Device::Rocm => super::rocm::available(app, &entry.backend, &entry.model),
            _ => entry.available_devices.contains(d),
        })
        .collect();
    if let Some(first) = choose(state.preference, &devices) {
        devices.sort_by_key(|d| *d != first);
    } else {
        devices.clear()
    }
    devices
}

pub(crate) async fn ensure(app: &tauri::AppHandle) {
    // Wait for any in-flight recheck before admitting a new task.
    if app.try_state::<State>().is_some() {
        let _ = inference_acceleration(app.clone(), AccelerationAction::Read).await;
    }
}

async fn read_preference(path: &std::path::Path) -> Result<Option<Device>, String> {
    match tokio::fs::read(path).await {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes).unwrap_or(Some(Device::Cpu))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("storage".into()),
    }
}

async fn detect(app: &tauri::AppHandle, preference: Option<Device>) -> Acceleration {
    #[cfg(any(windows, target_os = "linux"))]
    let cuda = super::cuda::refresh(app).await;
    #[cfg(not(any(windows, target_os = "linux")))]
    let cuda = CudaStatus::Unsupported;
    let rocm = super::rocm::refresh(app).await;
    let metal = probe("metal", cfg!(target_os = "macos")).await;
    let vulkan = probe("vulkan", cfg!(feature = "vulkan")).await;
    talechime::set_host_gpu_probes(metal == Check::Passed, vulkan == Check::Passed);
    let mut result = resolve(preference, cuda, rocm, metal, vulkan);
    if cfg!(windows) {
        result.components = Some(super::components::offers(app, cuda, rocm).await);
    }
    result
}

fn resolve(
    preference: Option<Device>,
    cuda: CudaStatus,
    rocm: RocmStatus,
    metal: Check,
    vulkan: Check,
) -> Acceleration {
    let available: Vec<_> = [
        (Device::Metal, metal == Check::Passed),
        (Device::Cuda, matches!(cuda, CudaStatus::Ready { .. })),
        (Device::Rocm, matches!(rocm, RocmStatus::Enabled)),
        (Device::Vulkan, vulkan == Check::Passed),
        (Device::Cpu, true),
    ]
    .into_iter()
    .filter_map(|(d, ok)| ok.then_some(d))
    .collect();
    Acceleration {
        preference,
        selected: choose(preference, &available).unwrap_or(Device::Cpu),
        components: None,
        available,
        cuda,
        rocm,
        vulkan,
        metal,
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn inference_acceleration(
    app: tauri::AppHandle,
    action: AccelerationAction,
) -> Result<Acceleration, String> {
    use AccelerationAction::*;
    let state = app.state::<State>();
    let _guard = state.gate.lock().await;
    let cached = current(&app);
    if matches!(action, Read)
        && let Some(result) = &cached
    {
        return Ok(result.clone());
    }
    let gate = app.state::<crate::desktop_updates::InstallGate>();
    let _permit = crate::desktop_updates::admit(gate.inner()).map_err(|_| "updating")?;
    let epoch = crate::telemetry::analytics_epoch(&app);
    let started = std::time::Instant::now();
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "storage")?
        .join("inference-device.json");
    let mut next = match cached {
        Some(s) if !matches!(action, Recheck) => s,
        _ => detect(&app, read_preference(&path).await?).await,
    };
    if matches!(action, Recheck)
        && let Some(engine) = app.try_state::<super::EngineState>()
    {
        *engine.catalog_memo.lock().await = None;
    }
    let trigger = match action {
        Read => "startup",
        Recheck => "recheck",
        Set { device } => {
            if device.is_some_and(|d| !next.available.contains(&d)) {
                return Err("unavailable".into());
            }
            tauri::async_runtime::spawn_blocking(move || {
                crate::atomic_json::save(&path, &device, Some(64))
            })
            .await
            .map_err(|_| "storage")?
            .map_err(|_| "storage")?;
            next.preference = device;
            next.selected = choose(device, &next.available).unwrap_or(Device::Cpu);
            "selection"
        }
    };
    *state.current.lock().map_err(|_| "state")? = Some(next.clone());
    if !matches!(action, Read) {
        crate::tts_routing::preferences_changed(&app)
    }
    if let Some(epoch) = epoch {
        crate::telemetry::capture_owned(
            &app,
            &epoch,
            "inference_acceleration_checked",
            serde_json::json!({
                "trigger":trigger,"device_preference":next.preference.map_or("auto",Device::as_str),
                "device":next.selected.as_str(),"fallback_reason":next.fallback(),
                "cuda":next.cuda,"rocm":next.rocm,"metal":next.metal,"vulkan":next.vulkan,
                "elapsed_ms":started.elapsed().as_millis(),"engine_rev":env!("SDK_REV")
            }),
        );
    }
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::{Check::*, Device::*, *};

    #[tokio::test]
    async fn preference_survives_restart_and_reset() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("inference-device.json");
        assert_eq!(read_preference(&path).await.unwrap(), None);
        for value in [
            Some(Cpu),
            Some(Cuda),
            Some(Metal),
            Some(Rocm),
            Some(Vulkan),
            None,
        ] {
            crate::atomic_json::save(&path, &value, Some(64)).unwrap();
            assert_eq!(read_preference(&path).await.unwrap(), value);
        }
        std::fs::write(&path, "invalid").unwrap();
        assert_eq!(read_preference(&path).await.unwrap(), Some(Cpu));
    }

    #[test]
    fn checks_control_auto_and_manual_routes() {
        let cuda = CudaStatus::Ready {
            cudnn: super::super::cuda::CudnnStatus::Ready,
        };
        assert_eq!(
            resolve(None, cuda, RocmStatus::Enabled, Unsupported, Passed).selected,
            Cuda
        );
        let route =
            |pref, rocm, metal, vk| resolve(pref, CudaStatus::RuntimeMissing, rocm, metal, vk);
        assert_eq!(
            route(None, RocmStatus::Enabled, Unsupported, Passed).selected,
            Rocm
        );
        assert_eq!(
            route(None, RocmStatus::Unsupported, Passed, Passed).selected,
            Metal
        );
        assert_eq!(
            route(None, RocmStatus::Failed, Failed, Passed).selected,
            Vulkan
        );
        assert_eq!(
            route(None, RocmStatus::Unsupported, Failed, Timeout).fallback(),
            Some("vulkan_timeout")
        );
        assert_eq!(
            route(Some(Rocm), RocmStatus::Failed, Unsupported, Passed).fallback(),
            Some("manual_unavailable")
        );
        assert_eq!(
            route(Some(Cpu), RocmStatus::Enabled, Unsupported, Passed).fallback(),
            None
        );
    }

    #[tokio::test]
    #[ignore = "requires the desktop executable and a working Vulkan driver"]
    async fn real_vulkan_probe_and_fallback() {
        let path = std::env::var_os("TALETWILL_PROBE_BINARY").unwrap();
        let mut bad = tokio::process::Command::new(&path);
        bad.env("CANDLE_VULKAN_DEVICE", "nonexistent-tt-probe");
        let route = |vk| {
            resolve(
                None,
                CudaStatus::Unsupported,
                RocmStatus::Unsupported,
                Unsupported,
                vk,
            )
        };
        assert_eq!(
            route(run_probe(tokio::process::Command::new(path), "vulkan").await).selected,
            Vulkan
        );
        let failed = route(run_probe(bad, "vulkan").await);
        assert_eq!(failed.selected, Cpu);
        assert_eq!(failed.fallback(), Some("vulkan_failed"));
    }

    #[test]
    fn order_and_manual_fallback() {
        for native in [Metal, Cuda, Rocm] {
            assert_eq!(choose(None, &[native, Vulkan, Cpu]), Some(native));
            assert_eq!(choose(Some(Cpu), &[native, Vulkan, Cpu]), Some(Cpu));
            assert_eq!(choose(Some(Vulkan), &[native, Vulkan, Cpu]), Some(Vulkan));
            assert_eq!(choose(Some(native), &[Vulkan, Cpu]), Some(Cpu));
        }
        assert_eq!(choose(None, &[Vulkan, Cpu]), Some(Vulkan));
        assert_eq!(choose(None, &[Cpu]), Some(Cpu));
        assert_eq!(choose(None, &[]), None);
    }
}
