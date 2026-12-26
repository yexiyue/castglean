use std::path::Path;
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::Type;
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::engine::EngineState;
use crate::tts_routing::hardware::{self, DeviceProfile};

pub const OFFICIAL_HF_ENDPOINT: &str = "https://huggingface.co";
pub const MIRROR_HF_ENDPOINT: &str = "https://hf-mirror.com";

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndpointProbe {
    pub endpoint: String,
    pub host: String,
    pub reachable: bool,
    pub latency_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PreflightReport {
    pub os: String,
    pub arch: String,
    pub metal_supported: bool,
    pub device_profile: DeviceProfile,
    pub cache_dir: String,
    pub disk_free_gb: f64,
    pub official: EndpointProbe,
    pub mirror: EndpointProbe,
    pub recommended_endpoint: Option<String>,
}

async fn probe_host(endpoint: &str, host: &str) -> EndpointProbe {
    let addr = format!("{host}:443");
    let start = Instant::now();
    let reachable = matches!(
        timeout(Duration::from_secs(3), TcpStream::connect(&addr)).await,
        Ok(Ok(_))
    );
    let latency_ms = reachable.then(|| start.elapsed().as_millis().min(u32::MAX as u128) as u32);
    EndpointProbe {
        endpoint: endpoint.to_string(),
        host: host.to_string(),
        reachable,
        latency_ms,
    }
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

    let (official, mirror, device_profile) = tokio::join!(
        probe_host(OFFICIAL_HF_ENDPOINT, "huggingface.co"),
        probe_host(MIRROR_HF_ENDPOINT, "hf-mirror.com"),
        hardware::detect_profile(),
    );

    let recommended_endpoint = choose_recommended_endpoint(&official, &mirror);

    let disk_free_gb = available_gb(&cache_dir);

    Ok(PreflightReport {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        metal_supported: cfg!(target_os = "macos"),
        device_profile,
        cache_dir: cache_dir.to_string_lossy().into_owned(),
        disk_free_gb: (disk_free_gb * 10.0).round() / 10.0,
        official,
        mirror,
        recommended_endpoint,
    })
}

fn choose_recommended_endpoint(official: &EndpointProbe, mirror: &EndpointProbe) -> Option<String> {
    match (
        official.reachable,
        official.latency_ms,
        mirror.reachable,
        mirror.latency_ms,
    ) {
        (true, Some(off_ms), true, Some(mir_ms)) => {
            if mir_ms < off_ms {
                Some(MIRROR_HF_ENDPOINT.to_string())
            } else {
                Some(OFFICIAL_HF_ENDPOINT.to_string())
            }
        }
        (true, _, false, _) => Some(OFFICIAL_HF_ENDPOINT.to_string()),
        (false, _, true, _) => Some(MIRROR_HF_ENDPOINT.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe(
        endpoint: &str,
        host: &str,
        reachable: bool,
        latency_ms: Option<u32>,
    ) -> EndpointProbe {
        EndpointProbe {
            endpoint: endpoint.to_string(),
            host: host.to_string(),
            reachable,
            latency_ms,
        }
    }

    #[test]
    fn picks_faster_reachable_endpoint() {
        let official = probe(OFFICIAL_HF_ENDPOINT, "huggingface.co", true, Some(220));
        let mirror = probe(MIRROR_HF_ENDPOINT, "hf-mirror.com", true, Some(45));
        assert_eq!(
            choose_recommended_endpoint(&official, &mirror).as_deref(),
            Some(MIRROR_HF_ENDPOINT)
        );

        let official_fast = probe(OFFICIAL_HF_ENDPOINT, "huggingface.co", true, Some(30));
        assert_eq!(
            choose_recommended_endpoint(&official_fast, &mirror).as_deref(),
            Some(OFFICIAL_HF_ENDPOINT)
        );
    }

    #[test]
    fn falls_back_when_one_or_both_unreachable() {
        let off_down = probe(OFFICIAL_HF_ENDPOINT, "huggingface.co", false, None);
        let mir_up = probe(MIRROR_HF_ENDPOINT, "hf-mirror.com", true, Some(60));
        assert_eq!(
            choose_recommended_endpoint(&off_down, &mir_up).as_deref(),
            Some(MIRROR_HF_ENDPOINT)
        );

        let mir_down = probe(MIRROR_HF_ENDPOINT, "hf-mirror.com", false, None);
        assert_eq!(choose_recommended_endpoint(&off_down, &mir_down), None);
    }

    #[test]
    fn available_gb_walks_up_to_existing_ancestor() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("not-yet-created").join("hub");
        assert!(available_gb(&nested) > 0.0);
    }
}
