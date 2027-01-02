//! Windows HIP is linked only by the packaged worker. No SDK path comes from IPC.
#[cfg(any(windows, target_os = "linux", test))]
use super::InferenceDevice;
use std::path::PathBuf;
use talechime::isolated::ModelKey;
use tauri::Manager;

#[derive(Default)]
pub(crate) struct State {
    route: std::sync::Mutex<Option<Route>>,
}

#[derive(Clone)]
#[cfg_attr(not(any(windows, target_os = "linux", test)), allow(dead_code))]
struct Route {
    binary: PathBuf,
    bin: PathBuf,
    ordinal: usize,
    models: Vec<ModelKey>,
    arch: String,
    vram: u64,
}

#[derive(Clone, Copy, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub(crate) enum RocmStatus {
    Unsupported,
    Failed,
    Enabled,
}

#[derive(Clone, serde::Serialize)]
pub(crate) struct Profile {
    pub(crate) gpu_arch: String,
    pub(crate) vram_gib_band: &'static str,
}

impl Route {
    fn profile(&self) -> Profile {
        Profile {
            gpu_arch: self.arch.clone(),
            vram_gib_band: crate::telemetry::memory_band(Some(self.vram)),
        }
    }
}

pub(crate) fn profile(app: &tauri::AppHandle, backend: &str, model: &str) -> Option<Profile> {
    let state = app.try_state::<State>()?;
    let route = state.route.lock().ok()?;
    let r = route.as_ref()?;
    r.models
        .iter()
        .any(|k| k.backend == backend && k.model == model)
        .then(|| r.profile())
}

pub(crate) fn available(app: &tauri::AppHandle, backend: &str, model: &str) -> bool {
    profile(app, backend, model).is_some()
}

#[cfg(any(windows, target_os = "linux", test))]
impl Route {
    fn start(&self, app: &tauri::AppHandle) -> anyhow::Result<super::gpu_client::GpuClient> {
        super::gpu_client::GpuClient::spawn(
            std::process::Command::new(&self.binary),
            std::slice::from_ref(&self.bin),
            &crate::storage::cache(app).join("rocm-worker"),
            super::gpu_client::Adapter::Rocm(self.ordinal),
        )
    }
}

#[cfg(any(windows, target_os = "linux", test))]
pub(super) async fn load(
    app: &tauri::AppHandle,
    registry: &talechime::Registry,
    voices: &std::path::Path,
    backend: &str,
    model: &str,
    cancel: &mut tokio::sync::watch::Receiver<bool>,
) -> anyhow::Result<super::gpu_client::GpuSession> {
    let key = ModelKey::resolve(registry, backend, model)?;
    let route = app
        .state::<State>()
        .route
        .lock()
        .ok()
        .and_then(|r| r.clone())
        .filter(|r| r.models.contains(&key))
        .ok_or_else(|| anyhow::anyhow!("ROCm model unavailable"))?;
    route
        .start(app)?
        .load(
            key,
            registry.downloads().cache_dir().to_owned(),
            voices,
            false,
            cancel,
        )
        .await
}

#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
pub(super) async fn select(bin: &std::path::Path) -> anyhow::Result<(usize, u64, String)> {
    use anyhow::{Context, ensure};
    let binary = bin.join("taletwill-rocm.exe");
    let root = PathBuf::from(std::env::var_os("SystemRoot").context("missing system directory")?);
    let mut cmd = tokio::process::Command::new(&binary);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    cmd.env_clear()
        .env("SystemRoot", &root)
        .env("ROCM_PATH", bin.parent().context("SDK")?)
        .env("CANDLE_ROCM_GEMM", "hip")
        .env(
            "PATH",
            std::env::join_paths([bin, root.join("System32").as_path()])?,
        )
        .current_dir(binary.parent().context("invalid worker path")?)
        .arg("--select")
        .kill_on_drop(true);
    use super::components::install::Stage;
    let output = tokio::time::timeout(std::time::Duration::from_secs(20), cmd.output())
        .await
        .context(Stage("timeout"))?
        .context(Stage("runtime"))?;
    if !output.status.success() {
        let reason = match output.status.code() {
            Some(20) => "no_adapter",
            Some(21) => "driver",
            Some(22) => "unsupported_arch",
            Some(23) => "runtime",
            Some(c) if matches!(c as u32, 0xc0000135 | 0xc0000139 | 0xc000007b) => "runtime",
            _ => "probe",
        };
        anyhow::bail!(Stage(reason));
    }
    let (index, rest) = std::str::from_utf8(&output.stdout)?
        .trim()
        .split_once(' ')
        .context("invalid adapter")?;
    let (bytes, arch) = rest.split_once(' ').context("missing architecture")?;
    ensure!(valid_arch(arch));
    let vram = bytes.parse::<u64>()?;
    Ok((index.parse()?, vram, arch.to_owned()))
}

#[cfg(windows)]
pub(super) async fn validate(app: &tauri::AppHandle, bin: PathBuf) -> anyhow::Result<()> {
    probe(app, bin).await.map(drop)
}

#[cfg(any(windows, test))]
#[cfg_attr(not(windows), allow(dead_code))]
async fn probe(app: &tauri::AppHandle, bin: PathBuf) -> anyhow::Result<Route> {
    use anyhow::ensure;
    use talechime::isolated::{Command, Outcome};
    let (ordinal, vram, arch) = select(&bin).await?;
    let mut route = Route {
        binary: bin.join("taletwill-rocm.exe"),
        bin,
        ordinal,
        models: vec![],
        arch,
        vram,
    };
    let mut client = route.start(app)?;
    let reply = client.request(Command::Probe).await;
    client.close().await?;
    let Outcome::Available { models } = reply? else {
        anyhow::bail!("probe failed")
    };
    let registry = app.state::<super::EngineState>().registry()?;
    route.models = models
        .into_iter()
        .filter(|k| {
            ModelKey::resolve(&registry, &k.backend, &k.model)
                .as_ref()
                .ok()
                == Some(k)
                && crate::tts_routing::policy::fits_model_memory(
                    &k.backend,
                    &k.model,
                    InferenceDevice::Rocm,
                    None,
                    Some(vram),
                )
        })
        .collect();
    ensure!(!route.models.is_empty());
    Ok(route)
}

#[cfg(any(windows, test))]
fn valid_arch(arch: &str) -> bool {
    arch.strip_prefix("gfx").is_some_and(|suffix| {
        (3..=4).contains(&suffix.len()) && suffix.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

pub(crate) async fn refresh(app: &tauri::AppHandle) -> RocmStatus {
    #[cfg(windows)]
    let directory = {
        let handle = app.clone();
        tokio::task::spawn_blocking(move || {
            super::components::bin(&handle, super::components::Accelerator::Rocm, "")
        })
        .await
        .ok()
        .flatten()
    };
    #[cfg(windows)]
    let route = match directory {
        Some(bin) => Some(probe(app, bin).await),
        None => None,
    };
    #[cfg(not(windows))]
    let route: Option<anyhow::Result<Route>> = None;
    let (status, ready) = match route {
        None => (RocmStatus::Unsupported, None),
        Some(Ok(r)) => (RocmStatus::Enabled, Some(r)),
        Some(Err(_)) => (RocmStatus::Failed, None),
    };
    let state = app.state::<State>();
    let Ok(mut current) = state.route.lock() else {
        return RocmStatus::Failed;
    };
    *current = ready;
    status
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_gfx_architecture_codes_can_leave_the_worker() {
        assert!(super::valid_arch("gfx1200"));
        assert!(super::valid_arch("gfx90a"));
        for bad in ["gpu", "gfx../", "gfx1200:path", "gfx12345", "gfxaaa@"] {
            assert!(!super::valid_arch(bad));
        }
    }
}
