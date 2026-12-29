//! CUDA readiness and per-model device selection owned by the desktop host.
#[cfg(any(windows, target_os = "linux", test))]
pub(super) mod diagnostics;
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) use diagnostics::Fault;
#[cfg(any(windows, target_os = "linux", test))]
mod driver;
#[cfg(any(windows, target_os = "linux"))]
mod host;
#[cfg(any(windows, target_os = "linux", test))]
pub(super) mod staging;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use super::cuda_client::CudaClient as Client;
#[cfg(any(windows, target_os = "linux"))]
pub(crate) use host::{State, active, load, preferred, ready};

#[cfg(any(windows, target_os = "linux"))]
use host::{Preference, set_preference, spawn_status};

#[derive(Clone, Copy, serde::Serialize, specta::Type)]
#[cfg_attr(not(any(windows, target_os = "linux")), allow(dead_code))]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum CudaStatus {
    Unsupported,
    Checking,
    DriverUnavailable,
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    NeedsDownload {
        total: u32,
    },
    #[cfg_attr(target_os = "linux", allow(dead_code))]
    Downloading {
        received: u32,
        total: u32,
    },
    Ready {
        enabled: bool,
    },
    Failed,
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn preferred(_: &tauri::AppHandle, _: &str, _: &str) -> bool {
    false
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn ready(_: &tauri::AppHandle, _: &str, _: &str) -> bool {
    false
}

#[cfg(not(any(windows, target_os = "linux")))]
pub(crate) fn active(_: &tauri::AppHandle) -> bool {
    false
}

#[tauri::command]
#[specta::specta]
pub(crate) fn cuda_runtime_status(app: tauri::AppHandle) -> CudaStatus {
    #[cfg(any(windows, target_os = "linux"))]
    {
        spawn_status(&app)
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
) -> Result<(), String> {
    #[cfg(any(windows, target_os = "linux"))]
    {
        let action = if enabled {
            Preference::Enable
        } else {
            Preference::Disable
        };
        let started = std::time::Instant::now();
        let mut facts = diagnostics::Diagnostics::default();
        let result = set_preference(&app, action, &mut facts).await;
        let elapsed = started.elapsed();
        crate::telemetry::capture_analytics(
            &app,
            "cuda_preference_result",
            serde_json::json!({ "requested_enabled": enabled, "success": result.is_ok() }),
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

#[cfg(any(windows, target_os = "linux"))]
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
