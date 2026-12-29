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
pub(crate) use super::cuda_client::GpuSession;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use host::{State, active, refresh, vram};
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) use host::{ensure_checked, load};

#[cfg(any(windows, target_os = "linux"))]
use host::set_preference;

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
    Ready { enabled: bool, cudnn: CudnnStatus },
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

#[tauri::command]
#[specta::specta]
pub(crate) async fn cuda_runtime_status(app: tauri::AppHandle) -> CudaStatus {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let status = host::refresh(&app).await;
        crate::telemetry::capture_analytics(&app, "cuda_status_checked", serde_json::json!(status));
        status
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = app;
        CudaStatus::Unsupported
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn cuda_runtime_enable(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<CudaStatus, String> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let started = std::time::Instant::now();
        let mut facts = diagnostics::Diagnostics::default();
        let result = set_preference(&app, enabled, &mut facts).await;
        let elapsed = started.elapsed();
        crate::telemetry::capture_analytics(
            &app,
            "cuda_preference_result",
            serde_json::json!({ "requested_enabled": enabled, "success": result.is_ok(), "status": result.as_ref().ok() }),
        );
        result.map_err(|error| {
            report_failure(&app, &facts, Some(enabled), elapsed, &error);
            "cuda_runtime_prepare_failed".into()
        })
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, enabled);
        Err("cuda_unavailable".into())
    }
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
