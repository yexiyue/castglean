use crate::engine::EngineState;
use crate::tts_routing::hardware::{self, DeviceProfile};
use serde::Serialize;
use specta::Type;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub os: String,
    pub arch: String,
    pub metal_supported: bool,
    pub device_profile: DeviceProfile,
    pub cache_dir: String,
    pub disk_free_gb: f64,
}
fn available_gb(path: &Path) -> f64 {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if candidate.exists() {
            if let Ok(bytes) = fs2::available_space(candidate) {
                return (bytes as f64) / (1024.0 * 1024.0 * 1024.0);
            }
            break;
        }
        current = candidate.parent();
    }
    0.0
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn setup_preflight(
    engine: tauri::State<'_, EngineState>,
) -> Result<PreflightReport, String> {
    let cache_dir = engine
        .download_config()
        .map(|cfg| cfg.cache_dir)
        .map_err(|err| err.to_string())?;

    let device_profile = hardware::detect_profile().await;

    let disk_free_gb = available_gb(&cache_dir);

    Ok(PreflightReport {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        metal_supported: cfg!(target_os = "macos"),
        device_profile,
        cache_dir: cache_dir.to_string_lossy().into_owned(),
        disk_free_gb: (disk_free_gb * 10.0).round() / 10.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn available_gb_walks_up_to_existing_ancestor() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("not-yet-created").join("hub");
        assert!(available_gb(&nested) > 0.0);
    }
}
