mod sample;
use std::path::Path;
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use rig_reqwest::reqwest;
use serde::Serialize;
use specta::Type;

use crate::engine::EngineState;
use crate::engine::config::parse_endpoint;
use crate::tts_routing::hardware::{self, DeviceProfile};

pub const OFFICIAL_HF_ENDPOINT: &str = "https://huggingface.co";
pub const MIRROR_HF_ENDPOINT: &str = "https://hf-mirror.com";
pub(crate) const NET_HF_ENDPOINT: &str = "https://hf-mirror.net";

/// A download source the app offers by name. Add a row only after verifying from a
/// mainland network that it answers the Hub `resolve` route; a site that merely opens a
/// port is not a mirror. Labels live in the UI, keyed by `id`.
pub(crate) struct KnownSource {
    pub id: &'static str,
    pub endpoint: &'static str,
    /// Also accept pinned, anonymous files without Hub metadata.
    pub allow_plain_http: bool,
}

pub(crate) const KNOWN_SOURCES: &[KnownSource] = &[
    KnownSource {
        id: "official",
        endpoint: OFFICIAL_HF_ENDPOINT,
        allow_plain_http: false,
    },
    KnownSource {
        id: "mirror",
        endpoint: MIRROR_HF_ENDPOINT,
        allow_plain_http: false,
    },
    KnownSource {
        id: "mirror_net",
        endpoint: NET_HF_ENDPOINT,
        allow_plain_http: true,
    },
];

/// The downloader's first request against a repo the app itself depends on. Reaching it
/// proves the endpoint serves Hub `resolve`, which a TCP handshake cannot.
const PROBE_PATH: &str = "yexiyue/talechime-resources/resolve/main/README.md";
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct EndpointProbe {
    pub id: String,
    pub endpoint: String,
    pub reachable: bool,
    pub rate_limited: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_verified: Option<bool>,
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
    /// One entry per known source, in table order.
    pub sources: Vec<EndpointProbe>,
    pub recommended_endpoint: Option<String>,
}

fn elapsed_ms(start: Instant) -> u32 {
    start.elapsed().as_millis().min(u32::MAX as u128) as u32
}

/// 2xx/3xx mean the route is served; 429 means served but throttled, which the
/// rate-limit fallback handles. Anything else, including a timeout, is not usable.
fn probe_accepts(status: u16) -> bool {
    (200..400).contains(&status) || status == 429
}

fn probe_client(timeout: Duration) -> Result<reqwest::Client, reqwest::Error> {
    let builder = reqwest::Client::builder()
        .timeout(timeout)
        .redirect(reqwest::redirect::Policy::none());
    #[cfg(test)]
    let builder = builder.no_proxy();
    builder.build()
}

async fn probe_with(client: &reqwest::Client, id: &'static str, endpoint: &str) -> EndpointProbe {
    let url = format!("{}/{PROBE_PATH}", endpoint.trim_end_matches('/'));
    let start = Instant::now();
    let status = client
        .head(&url)
        .send()
        .await
        .ok()
        .map(|r| r.status().as_u16());
    let reachable = status.is_some_and(probe_accepts);
    EndpointProbe {
        id: id.to_owned(),
        endpoint: endpoint.to_owned(),
        reachable,
        rate_limited: status == Some(429),
        sample_verified: None,
        latency_ms: reachable.then(|| elapsed_ms(start)),
    }
}

async fn probe_endpoint(source: &KnownSource) -> EndpointProbe {
    let KnownSource {
        id,
        endpoint,
        allow_plain_http,
    } = *source;
    let deadline = tokio::time::Instant::now() + PROBE_TIMEOUT;
    match probe_client(PROBE_TIMEOUT) {
        Ok(client) => {
            let mut result = probe_with(&client, id, endpoint).await;
            // Rank the same HEAD on all sources. A file-only mirror must also
            // serve actual pinned content before we can select it automatically.
            if allow_plain_http && result.reachable && !result.rate_limited {
                result.sample_verified = Some(false);
                let _ =
                    tokio::time::timeout_at(deadline, sample::verify_file(&client, &mut result))
                        .await;
            }
            result
        }
        Err(_) => EndpointProbe {
            id: id.to_owned(),
            endpoint: endpoint.to_owned(),
            reachable: false,
            rate_limited: false,
            sample_verified: None,
            latency_ms: None,
        },
    }
}

/// Probe one user-supplied endpoint without assuming Hub support.
#[tauri::command]
#[specta::specta]
pub(crate) async fn setup_probe_endpoint(endpoint: String) -> Result<EndpointProbe, String> {
    parse_endpoint(&endpoint)
        .ok_or_else(|| "下载源必须是无内嵌凭据的有效 http(s) URL".to_owned())?;
    Ok(sample::probe(endpoint.trim()).await)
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

fn best_source(sources: &[EndpointProbe], prefer_official: bool) -> Option<String> {
    sources
        .iter()
        .filter(|probe| {
            probe.reachable
                && !probe.rate_limited
                && KNOWN_SOURCES.iter().any(|source| {
                    source.id == probe.id
                        && source.endpoint == probe.endpoint
                        && (!source.allow_plain_http || probe.sample_verified == Some(true))
                })
        })
        .min_by_key(|probe| {
            (
                prefer_official && probe.id != "official",
                probe.latency_ms.unwrap_or(u32::MAX),
            )
        })
        .map(|probe| probe.endpoint.clone())
}

fn candidates(exclude: Option<&str>) -> impl Iterator<Item = &'static KnownSource> + '_ {
    KNOWN_SOURCES
        .iter()
        .filter(move |source| Some(source.id) != exclude)
}

async fn probe_sources(exclude: Option<&str>) -> Vec<EndpointProbe> {
    join_all(candidates(exclude).map(probe_endpoint)).await
}

pub(crate) async fn fallback_endpoint(from: &str) -> Option<String> {
    best_source(&probe_sources(Some(from)).await, true)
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

    let (device_profile, sources) = tokio::join!(hardware::detect_profile(), probe_sources(None));
    let recommended_endpoint = best_source(&sources, false);

    let disk_free_gb = available_gb(&cache_dir);

    Ok(PreflightReport {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        metal_supported: cfg!(target_os = "macos"),
        device_profile,
        cache_dir: cache_dir.to_string_lossy().into_owned(),
        disk_free_gb: (disk_free_gb * 10.0).round() / 10.0,
        sources,
        recommended_endpoint,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Accepts one request, reports its headers and answers with `status` (or hangs on `None`).
    pub(super) async fn serve(
        status: Option<u16>,
    ) -> (
        String,
        tokio::sync::oneshot::Receiver<String>,
        tokio::task::JoinHandle<()>,
    ) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let (seen, report) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                let Ok(n) = socket.read(&mut chunk).await else {
                    break;
                };
                if n == 0 {
                    break;
                }
                request.extend_from_slice(&chunk[..n]);
            }
            let _ = seen.send(String::from_utf8_lossy(&request).into_owned());
            if let Some(status) = status {
                let reason = match status {
                    200..=299 => "OK",
                    300..=399 => "Redirect",
                    429 => "Too Many Requests",
                    _ => "Error",
                };
                let _ = socket
                    .write_all(format!("HTTP/1.1 {status} {reason}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes())
                    .await;
            } else {
                std::future::pending::<()>().await;
            }
        });
        (endpoint, report, task)
    }

    async fn probe(status: Option<u16>) -> EndpointProbe {
        let (endpoint, _seen, task) = serve(status).await;
        let client = probe_client(Duration::from_millis(300)).unwrap();
        let result = probe_with(&client, "test", &endpoint).await;
        task.abort();
        result
    }

    fn choose_recommended(sources: &[EndpointProbe]) -> Option<String> {
        best_source(sources, false)
    }

    fn pick_fallback(sources: &[EndpointProbe]) -> Option<String> {
        best_source(sources, true)
    }

    fn canned(id: &'static str, endpoint: &str, reachable: bool, latency_ms: u32) -> EndpointProbe {
        EndpointProbe {
            id: id.into(),
            endpoint: endpoint.into(),
            reachable,
            rate_limited: false,
            sample_verified: None,
            latency_ms: Some(latency_ms),
        }
    }

    #[tokio::test]
    async fn served_routes_are_reachable_regardless_of_redirect_or_throttle() {
        for status in [200u16, 302, 307, 429] {
            let result = probe(Some(status)).await;
            assert!(result.reachable, "{status} must count as reachable");
            assert!(result.latency_ms.is_some());
            assert_eq!(result.rate_limited, status == 429);
            if result.rate_limited {
                assert!(choose_recommended(std::slice::from_ref(&result)).is_none());
                assert!(pick_fallback(&[result]).is_none());
            }
        }
    }

    #[tokio::test]
    async fn errors_and_hanging_servers_are_not_reachable() {
        for status in [404u16, 500] {
            let result = probe(Some(status)).await;
            assert!(!result.reachable, "{status} must not count as reachable");
            assert_eq!(result.latency_ms, None);
        }
        // The port is open but nothing answers: the one case a TCP probe gets wrong.
        assert!(!probe(None).await.reachable);
    }

    #[tokio::test]
    async fn probe_is_a_head_against_the_resolve_route_and_tolerates_a_trailing_slash() {
        let (endpoint, seen, task) = serve(Some(200)).await;
        let client = probe_client(Duration::from_secs(2)).unwrap();
        let result = probe_with(&client, "test", &format!("{endpoint}/")).await;
        let request = seen.await.unwrap();
        task.abort();
        assert!(
            request
                .starts_with("HEAD /yexiyue/talechime-resources/resolve/main/README.md HTTP/1.1"),
            "{request}"
        );
        assert_eq!(
            result.endpoint,
            format!("{endpoint}/"),
            "the user's spelling is kept"
        );
        assert!(result.reachable);
    }

    #[test]
    fn recommends_the_fastest_reachable_source_or_nothing() {
        let up = |id, endpoint, latency| canned(id, endpoint, true, latency);
        let down = |id, endpoint| canned(id, endpoint, false, 0);
        let official = (OFFICIAL_HF_ENDPOINT, 220);
        let mirror = (MIRROR_HF_ENDPOINT, 45);
        assert_eq!(
            choose_recommended(&[
                up("official", official.0, official.1),
                up("mirror", mirror.0, mirror.1)
            ])
            .as_deref(),
            Some(MIRROR_HF_ENDPOINT)
        );
        assert_eq!(
            choose_recommended(&[
                down("official", official.0),
                up("mirror", mirror.0, mirror.1)
            ])
            .as_deref(),
            Some(MIRROR_HF_ENDPOINT)
        );
        assert_eq!(
            choose_recommended(&[down("official", official.0), down("mirror", mirror.0)]),
            None
        );
    }

    #[test]
    fn fallback_prefers_official_then_the_fastest_reachable_mirror() {
        let up = |id, endpoint, latency| canned(id, endpoint, true, latency);
        let down = |id, endpoint| canned(id, endpoint, false, 0);
        let official = (OFFICIAL_HF_ENDPOINT, 900);
        let mirror = (MIRROR_HF_ENDPOINT, 40);
        assert_eq!(
            pick_fallback(&[
                up("official", official.0, official.1),
                up("mirror", mirror.0, mirror.1)
            ])
            .as_deref(),
            Some(OFFICIAL_HF_ENDPOINT)
        );
        assert_eq!(
            pick_fallback(&[
                down("official", official.0),
                up("mirror", mirror.0, mirror.1)
            ])
            .as_deref(),
            Some(MIRROR_HF_ENDPOINT)
        );
        assert_eq!(
            pick_fallback(&[down("official", official.0), down("mirror", mirror.0)]),
            None
        );
    }

    #[test]
    fn file_mirror_needs_verified_content_and_can_replace_a_throttled_mirror() {
        let mut net = canned("mirror_net", NET_HF_ENDPOINT, true, 15);
        let mut official = canned("official", OFFICIAL_HF_ENDPOINT, true, 150);
        let mut mirror = canned("mirror", MIRROR_HF_ENDPOINT, true, 40);
        for sample in [None, Some(false)] {
            net.sample_verified = sample;
            assert!(choose_recommended(std::slice::from_ref(&net)).is_none());
            assert!(pick_fallback(std::slice::from_ref(&net)).is_none());
        }
        net.sample_verified = Some(true);
        assert_eq!(
            choose_recommended(&[official.clone(), mirror.clone(), net.clone()]).as_deref(),
            Some(NET_HF_ENDPOINT)
        );
        assert_eq!(
            pick_fallback(&[net.clone(), official.clone()]).as_deref(),
            Some(OFFICIAL_HF_ENDPOINT)
        );
        official.reachable = false;
        mirror.rate_limited = true;
        assert_eq!(
            pick_fallback(&[official, mirror, net.clone()]).as_deref(),
            Some(NET_HF_ENDPOINT)
        );
        net.rate_limited = true;
        assert!(choose_recommended(std::slice::from_ref(&net)).is_none());
        assert!(pick_fallback(&[net]).is_none());
        for id in ["mirror", "mirror_net"] {
            assert!(candidates(Some(id)).all(|s| s.id != id));
        }
        assert!(candidates(Some("mirror")).any(|s| s.endpoint == NET_HF_ENDPOINT));
        assert!(candidates(Some("mirror_net")).any(|s| s.endpoint == MIRROR_HF_ENDPOINT));
    }

    #[tokio::test]
    #[ignore = "real anonymous HEAD and pinned licence requests"]
    async fn real_net_mirror_serves_the_pinned_sample() {
        let source = KNOWN_SOURCES
            .iter()
            .find(|s| s.endpoint == NET_HF_ENDPOINT)
            .unwrap();
        let result = probe_endpoint(source).await;
        eprintln!("{result:?}");
        assert_eq!(
            choose_recommended(&[result]).as_deref(),
            Some(NET_HF_ENDPOINT)
        );
    }

    #[tokio::test]
    async fn model_download_sends_an_anonymous_resolve_request() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let (endpoint, seen, task) = serve(Some(404)).await;
        let settings = crate::engine::config::EngineSettings {
            download_endpoint: Some(endpoint),
            ..Default::default()
        };
        let config = settings.download_config(&root.path().join("hub"))?;
        let registry = talechime::Registry::with_storage_paths(
            root.path().join("engine"),
            root.path().join("cache"),
            &config,
            Default::default(),
        )?;
        let plan = registry
            .resolve("moss", Some("realtime-1.7b"))?
            .resource_plan()
            .await?;
        let (tx, _rx) = tokio::sync::mpsc::channel(64);
        let (result, request) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(plan.prepare(tx), seen)
        })
        .await?;
        task.await?;
        assert!(result.is_err());
        let request = request?.to_ascii_lowercase();
        assert!(request.lines().next().unwrap().contains("/resolve/"));
        assert!(!request.contains("authorization:"));
        Ok(())
    }

    #[tokio::test]
    async fn custom_probe_validates_before_sending_a_request() {
        let (endpoint, seen, task) = serve(Some(200)).await;
        let probe = setup_probe_endpoint(endpoint).await.unwrap();
        assert!(probe.reachable);
        assert_eq!(probe.id, "custom");
        assert!(
            !seen
                .await
                .unwrap()
                .to_ascii_lowercase()
                .contains("authorization:")
        );
        task.await.unwrap();
        for endpoint in [
            "ftp://hf-mirror.com",
            "https://user:pw@hf-mirror.com",
            "hf-mirror.com",
            "",
        ] {
            assert!(
                setup_probe_endpoint(endpoint.into()).await.is_err(),
                "{endpoint:?}"
            );
        }
    }

    #[test]
    fn available_gb_walks_up_to_existing_ancestor() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("not-yet-created").join("hub");
        assert!(available_gb(&nested) > 0.0);
    }
}
