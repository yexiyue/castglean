//! Resolve pinned archives and hardware-specific offers without downloading anything.
use crate::engine::{
    cuda::{CudaStatus, CudnnStatus},
    rocm::RocmStatus,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::LazyLock,
};
use tauri::Manager;

#[derive(Clone, Deserialize)]
pub(super) struct Asset {
    pub(super) url: String,
    pub(super) bytes: u64,
    pub(super) sha256: String,
    #[serde(default)]
    pub(super) files: BTreeMap<String, String>,
}
type Catalog = BTreeMap<String, Asset>;
pub(super) fn runtimes() -> &'static Catalog {
    static DATA: LazyLock<Catalog> =
        LazyLock::new(|| serde_json::from_str(include_str!("runtime.json")).unwrap_or_default());
    &DATA
}

#[cfg(windows)]
fn workers() -> &'static Catalog {
    static DATA: LazyLock<Catalog> = LazyLock::new(|| {
        serde_json::from_str(include_str!(concat!(
            env!("OUT_DIR"),
            "/windows-packages.json"
        )))
        .unwrap_or_default()
    });
    &DATA
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Accelerator {
    Cuda,
    Cudnn,
    Rocm,
}
impl Accelerator {
    pub(super) fn name(self) -> &'static str {
        match self {
            Self::Cuda => "cuda",
            Self::Cudnn => "cudnn",
            Self::Rocm => "rocm",
        }
    }
    #[cfg(windows)]
    fn key(self, arch: &str) -> String {
        if self == Self::Rocm {
            self.name().into()
        } else {
            format!("{}-{arch}", self.name())
        }
    }
}

pub(super) fn root(app: &tauri::AppHandle) -> anyhow::Result<PathBuf> {
    Ok(app.path().app_local_data_dir()?.join("inference"))
}

#[cfg(windows)]
pub(crate) fn bin(app: &tauri::AppHandle, kind: Accelerator, arch: &str) -> Option<PathBuf> {
    let asset = workers().get(&kind.key(arch))?;
    let dir = root(app).ok()?.join(kind.name());
    (valid(kind, &dir, asset) && super::archive::verified_workers(&dir, asset))
        .then(|| dir.join("bin"))
}

pub(super) fn revision(kind: Accelerator, asset: &Asset) -> String {
    use sha2::{Digest, Sha256};
    let mut hash = Sha256::new();
    hash.update(&asset.sha256);
    for (name, pin) in runtimes() {
        let group = match name.as_str() {
            "cudnn" => "cudnn",
            "core" | "libraries" => "rocm",
            key if key.starts_with("device-") => "rocm",
            _ => "cuda",
        };
        if kind.name() == group {
            hash.update(&pin.sha256);
        }
    }
    format!("{:x}", hash.finalize())
}

fn valid(kind: Accelerator, dir: &Path, asset: &Asset) -> bool {
    std::fs::read_to_string(dir.join("revision")).is_ok_and(|v| v == revision(kind, asset))
        && asset
            .files
            .keys()
            .all(|name| dir.join("bin").join(name).is_file())
}

#[derive(Clone, Serialize, specta::Type)]
pub(crate) struct ComponentOffer {
    kind: Accelerator,
    state: ComponentState,
    system: bool,
    uncertain: bool,
    #[specta(type=f64)]
    worker_bytes: u64,
    #[specta(type=f64)]
    bytes: u64,
}

pub(super) struct Plan {
    pub(super) kind: Accelerator,
    pub(super) uncertain: bool,
    pub(super) key: String,
    pub(super) worker: &'static Asset,
    pub(super) archives: &'static [&'static str],
}
#[cfg(windows)]
pub(super) const CUDA_LIBRARIES: &[&str] = &["cuda_cudart", "libcublas", "libcurand", "cuda_nvrtc"];

impl Plan {
    fn bytes(&self) -> u64 {
        self.worker.bytes
            + self
                .archives
                .iter()
                .map(|k| runtimes()[*k].bytes)
                .sum::<u64>()
            + if self.kind == Accelerator::Rocm {
                runtimes()
                    .iter()
                    .filter(|(k, _)| k.starts_with("device-"))
                    .map(|(_, a)| a.bytes)
                    .max()
                    .unwrap_or_default()
            } else {
                0
            }
    }
}

#[cfg(windows)]
fn amd_display() -> bool {
    let Ok(display) = windows_registry::LOCAL_MACHINE
        .open(r"SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}")
    else {
        return false;
    };
    display.keys().is_ok_and(|mut keys| {
        keys.any(|k| {
            display
                .open(k)
                .and_then(|a| a.get_string("MatchingDeviceId"))
                .is_ok_and(|id| id.to_ascii_lowercase().contains("ven_1002"))
        })
    })
}

pub(super) async fn plans(app: &tauri::AppHandle) -> Vec<Plan> {
    let mut result = Vec::new();
    #[cfg(windows)]
    {
        use Accelerator::*;
        if workers().is_empty() {
            return result;
        }
        if let Some(gpu) = crate::engine::cuda::hardware_gpu().await {
            let mut add = |kind: Accelerator, archives: &'static [&'static str]| {
                let key = kind.key(&gpu.target);
                if let Some(worker) = workers().get(&key)
                    && archives.iter().all(|k| runtimes().contains_key(*k))
                {
                    result.push(Plan {
                        kind,
                        uncertain: false,
                        worker,
                        key,
                        archives,
                    });
                }
            };
            add(Cuda, CUDA_LIBRARIES);
            if let (Some(asset), Ok(root)) = (workers().get(&Cuda.key(&gpu.target)), root(app))
                && valid(Cuda, &root.join(Cuda.name()), asset)
            {
                add(Cudnn, &["cudnn"]);
            }
        }
        let discrete = super::adapter::discrete_amd();
        if let Some(worker) = workers().get("rocm")
            && runtimes().contains_key("core")
            && runtimes().contains_key("libraries")
            && discrete.unwrap_or_else(amd_display)
        {
            result.push(Plan {
                kind: Rocm,
                uncertain: discrete.is_none(),
                worker,
                key: Rocm.key(""),
                archives: &["core", "libraries"],
            });
        }
    }
    #[cfg(not(windows))]
    let _ = (&mut result, app);
    result
}

#[derive(Clone, Copy, PartialEq, Debug, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
enum ComponentState {
    Missing,
    Ready,
    Update,
    Repair,
    Unavailable,
}

fn state(
    kind: Accelerator,
    dir: &Path,
    asset: Option<&Asset>,
    cuda: CudaStatus,
    rocm: RocmStatus,
) -> ComponentState {
    use ComponentState::*;
    if !dir.is_dir() {
        return Missing;
    }
    let Some(asset) = asset else {
        return Unavailable;
    };
    if std::fs::read_to_string(dir.join("revision")).is_ok_and(|rev| {
        rev.len() == 64
            && rev.bytes().all(|b| b.is_ascii_hexdigit())
            && rev != revision(kind, asset)
    }) {
        return Update;
    }
    if !valid(kind, dir, asset) {
        return Repair;
    }
    match kind {
        Accelerator::Cuda => match cuda {
            CudaStatus::Ready { .. } => Ready,
            CudaStatus::RuntimeMissing | CudaStatus::Failed => Repair,
            _ => Unavailable,
        },
        Accelerator::Cudnn => match cuda {
            CudaStatus::Ready {
                cudnn: CudnnStatus::Ready,
            } => Ready,
            CudaStatus::Ready { .. } => Repair,
            _ => Unavailable,
        },
        Accelerator::Rocm => match rocm {
            RocmStatus::Enabled => Ready,
            RocmStatus::Failed | RocmStatus::Unsupported => Repair,
        },
    }
}

pub(crate) async fn offers(
    app: &tauri::AppHandle,
    cuda: CudaStatus,
    rocm: RocmStatus,
) -> Vec<ComponentOffer> {
    let Ok(root) = root(app) else { return vec![] };
    let plans = plans(app).await;
    [Accelerator::Cuda, Accelerator::Cudnn, Accelerator::Rocm]
        .into_iter()
        .filter_map(|kind| {
            let dir = root.join(kind.name());
            let plan = plans.iter().find(|p| p.kind == kind);
            let state = state(kind, &dir, plan.map(|p| p.worker), cuda, rocm);
            if state == ComponentState::Missing && plan.is_none() {
                return None;
            }
            let system = state == ComponentState::Ready
                && match kind {
                    Accelerator::Cuda => !dir.join("bin/cudart64_13.dll").is_file(),
                    Accelerator::Cudnn => !dir.join("bin/cudnn64_9.dll").is_file(),
                    Accelerator::Rocm => false,
                };
            Some(ComponentOffer {
                kind,
                state,
                system,
                uncertain: plan.is_some_and(|p| p.uncertain),
                worker_bytes: plan.map_or(0, |p| p.worker.bytes),
                bytes: plan.map_or(0, Plan::bytes),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readiness_requires_a_valid_install_and_probe() {
        use ComponentState::*;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let asset = &runtimes()["cuda_cudart"];
        let check = |cuda| {
            state(
                Accelerator::Cuda,
                dir,
                Some(asset),
                cuda,
                RocmStatus::Unsupported,
            )
        };
        let ready = CudaStatus::Ready {
            cudnn: CudnnStatus::Missing,
        };
        assert_eq!(check(ready), Repair);
        std::fs::write(dir.join("revision"), "0".repeat(64)).unwrap();
        assert_eq!(check(ready), Update);
        std::fs::write(dir.join("revision"), revision(Accelerator::Cuda, asset)).unwrap();
        for name in asset.files.keys() {
            let path = dir.join("bin").join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, []).unwrap();
        }
        assert_eq!(check(ready), Ready);
        assert_eq!(check(CudaStatus::Failed), Repair);
        assert_eq!(check(CudaStatus::DriverTooOld), Unavailable);
    }
    #[test]
    fn pinned_runtime_catalog_covers_supported_devices() {
        let pins = runtimes();
        for key in [
            "cuda_cudart",
            "libcublas",
            "libcurand",
            "cuda_nvrtc",
            "cudnn",
            "core",
            "libraries",
            "device-gfx1100",
            "device-gfx1101",
            "device-gfx1102",
            "device-gfx1200",
            "device-gfx1201",
        ] {
            let pin = &pins[key];
            assert!(
                pin.bytes > 0
                    && pin.sha256.len() == 64
                    && pin.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            );
            assert!(
                pin.url
                    .starts_with("https://developer.download.nvidia.com/")
                    || pin.url.starts_with("https://stable.repo.amd.com/")
            );
        }
    }
}
