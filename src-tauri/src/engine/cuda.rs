//! CUDA readiness and per-model device selection owned by the desktop host.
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
        let result = set_preference(&app, action).await;
        crate::telemetry::capture_analytics(
            &app,
            "cuda_preference_result",
            serde_json::json!({ "requested_enabled": enabled, "success": result.is_ok() }),
        );
        result.map_err(|error| {
            tracing::warn!(event = "cuda_runtime_prepare_failed", %error);
            "cuda_runtime_prepare_failed".into()
        })
    }
    #[cfg(not(any(windows, target_os = "linux")))]
    {
        let _ = (app, enabled);
        Err("cuda_unavailable".into())
    }
}
