//! CUDA readiness and per-model device selection owned by the desktop host.
#[cfg(any(windows, target_os = "linux", test))]
pub(super) mod diagnostics;
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) use diagnostics::Fault;
#[cfg(any(windows, target_os = "linux", test))]
mod driver;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use driver::hardware_gpu;
#[cfg(any(windows, target_os = "linux", test))]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
mod host;
#[cfg(any(windows, target_os = "linux", test))]
mod runtime;
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) use host::load;
#[cfg(windows)]
pub(super) use host::validate;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use host::{State, active, refresh, vram};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, specta::Type)]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
#[serde(rename_all = "snake_case")]
pub(crate) enum CudnnStatus {
    Missing,
    Failed,
    Ready,
}

#[derive(Clone, Copy, serde::Serialize, specta::Type)]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum CudaStatus {
    Unsupported,
    DetectionFailed,
    UnsupportedGpu,
    DriverTooOld,
    RuntimeMissing,
    Ready { cudnn: CudnnStatus },
    Failed,
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn vram(_: &tauri::AppHandle, _: &str, _: &str, _: bool) -> Option<u64> {
    None
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn active(_: &tauri::AppHandle) -> bool {
    false
}

#[cfg(any(windows, target_os = "linux", test))]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
fn report_failure(
    app: &tauri::AppHandle,
    facts: &diagnostics::Diagnostics,
    requested: Option<bool>,
    elapsed: std::time::Duration,
    error: &anyhow::Error,
) {
    let Fault { stage, reason, .. } = Fault::classify(error);
    let details = facts.details(requested, elapsed, error);
    tracing::warn!(target: "reported", event = "cuda_runtime_prepare_failed", stage, reason, %details);
    crate::telemetry::report_cuda(app, stage, reason, details);
}
