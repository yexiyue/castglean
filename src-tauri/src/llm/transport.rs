//! A bounded HTTP transport for text LLM requests. No redirects or multipart operations.
use futures_util::StreamExt;
use rig_core::http_client::{
    self, Bytes, HttpClientExt, LazyBody, MultipartForm, Request, Response, StreamingResponse,
};
use rig_reqwest::reqwest;
use std::time::{Duration, Instant};

const MAX_HTTP_BYTES: usize = 64 * 1024 * 1024;

pub(crate) type RequestAccounting =
    std::sync::Arc<dyn Fn(usize) -> Result<(), super::LlmError> + Send + Sync>;

#[derive(Clone)]
pub(crate) struct WireAccounting(pub(crate) Option<RequestAccounting>);

tokio::task_local! { pub(crate) static WIRE_ACCOUNTING: WireAccounting; }

#[derive(Clone)]
pub(crate) struct BoundedHttp {
    client: reqwest::Client,
    account: Option<RequestAccounting>,
    run_lease: Option<std::sync::Arc<super::config::ConnectionLease>>,
    listing: Option<std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>>>,
}
impl BoundedHttp {
    pub fn capture_listing(
        mut self,
        target: std::sync::Arc<std::sync::Mutex<Vec<serde_json::Value>>>,
    ) -> Self {
        self.listing = Some(target);
        self
    }
    pub fn with_account(mut self, account: RequestAccounting) -> Self {
        self.account = Some(account);
        self
    }
    pub fn new(endpoint: &str) -> Result<Self, super::LlmError> {
        Self::build(endpoint, Duration::from_secs(120))
    }
    pub(super) fn for_run(endpoint: &str) -> Result<Self, super::LlmError> {
        Self::build(endpoint, Duration::from_secs(600))
    }
    pub(super) fn leased(
        lease: std::sync::Arc<super::config::ConnectionLease>,
    ) -> Result<Self, super::LlmError> {
        let mut transport = Self::for_run(&lease.connection.endpoint)?;
        transport.run_lease = Some(lease);
        Ok(transport)
    }
    #[cfg(test)]
    pub(super) fn with_timeout(endpoint: &str, timeout: Duration) -> Result<Self, super::LlmError> {
        Self::build(endpoint, timeout)
    }
    fn build(endpoint: &str, timeout: Duration) -> Result<Self, super::LlmError> {
        let endpoint =
            url::Url::parse(endpoint).map_err(|_| super::LlmError::InvalidConfiguration)?;
        let loopback = match endpoint.host() {
            Some(url::Host::Domain("localhost")) => true,
            Some(url::Host::Ipv4(address)) => address.is_loopback(),
            Some(url::Host::Ipv6(address)) => address.is_loopback(),
            _ => false,
        };
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .timeout(timeout);
        // Local services must stay local even when a system proxy is enabled.
        if loopback {
            builder = builder.no_proxy();
        }
        builder
            .build()
            .map(|client| Self {
                client,
                account: None,
                run_lease: None,
                listing: None,
            })
            .map_err(|_| super::LlmError::Network)
    }
}
fn rejected() -> http_client::Error {
    http_client::Error::permanent(std::io::Error::other("llm_transport_limit"))
}

struct HttpObservation {
    id: uuid::Uuid,
    host: String,
    started: Option<Instant>,
    status: Option<u16>,
    bytes: usize,
}

impl HttpObservation {
    fn finish(&mut self, reason: &'static str) {
        let Some(started) = self.started.take() else {
            return;
        };
        let duration_ms = started.elapsed().as_millis() as u64;
        if matches!(
            reason,
            "headers_failed" | "http_status" | "body_failed" | "body_limit"
        ) {
            tracing::warn!(
                event = "llm_request_failed",
                http_request_id = %self.id,
                host = self.host,
                status = self.status,
                reason,
                bytes = self.bytes,
                duration_ms,
            );
        } else {
            tracing::debug!(
                target: "perf",
                event = "llm_http_finished",
                http_request_id = %self.id,
                host = self.host,
                status = self.status,
                reason,
                bytes = self.bytes,
                duration_ms,
            );
        }
    }
}

impl Drop for HttpObservation {
    fn drop(&mut self) {
        // A provider parser can consume a terminal event before HTTP EOF.
        let reason = if self.status.is_some() {
            "reader_closed"
        } else {
            "request_dropped"
        };
        self.finish(reason);
    }
}

impl HttpClientExt for BoundedHttp {
    fn send(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        let this = self.clone();
        let listing = self.listing.clone();
        async move {
            let response = this.send_streaming(req).await?;
            let (parts, mut stream) = response.into_parts();
            let body: LazyBody = Box::pin(async move {
                let mut bytes = Vec::new();
                while let Some(chunk) = stream.next().await {
                    bytes.extend_from_slice(&chunk?);
                }
                if let Some(listing) = listing
                    && let Ok(value) = serde_json::from_slice::<serde_json::Value>(&bytes)
                    && let Ok(mut target) = listing.lock()
                    && let Some(entries) = value.get("data").and_then(|v| v.as_array())
                {
                    let used: usize = target
                        .iter()
                        .filter_map(|page| page.get("data")?.as_array())
                        .map(Vec::len)
                        .sum();
                    let data: Vec<_> = entries
                        .iter()
                        .filter_map(|entry| {
                            let id = entry.get("id")?.as_str()?;
                            let levels = entry.get("reasoning_levels")?.as_array()?;
                            if id.len() > 1024 {
                                return None;
                            }
                            let levels: Vec<_> = levels
                                .iter()
                                .filter_map(|level| level.as_str())
                                .filter(|level| {
                                    matches!(
                                        *level,
                                        "none"
                                            | "minimal"
                                            | "low"
                                            | "medium"
                                            | "high"
                                            | "xhigh"
                                            | "max"
                                            | "ultra"
                                    )
                                })
                                .take(16)
                                .collect();
                            Some(serde_json::json!({"id": id, "reasoning_levels": levels}))
                        })
                        .take(4096usize.saturating_sub(used))
                        .collect();
                    if !data.is_empty() {
                        target.push(serde_json::json!({"data": data}));
                    }
                }
                #[cfg(test)]
                super::test_support::public_diagnostic("http-response", &bytes);
                Ok(Bytes::from(bytes))
            });
            Ok(Response::from_parts(parts, body))
        }
    }
    #[expect(
        clippy::manual_async_fn,
        reason = "HttpClientExt requires an owned static future independent of the borrowed client"
    )]
    fn send_multipart(
        &self,
        _: Request<MultipartForm>,
    ) -> impl Future<Output = http_client::Result<Response<LazyBody>>> + Send + 'static {
        async { Err(rejected()) }
    }
    fn send_streaming(
        &self,
        req: Request<Bytes>,
    ) -> impl Future<Output = http_client::Result<StreamingResponse>> + Send {
        let client = self.client.clone();
        // Capture the exact dispatch before crossing into the blocking accounting worker.
        let account = if self.run_lease.is_some() {
            WIRE_ACCOUNTING
                .try_with(|account| account.0.clone())
                .ok()
                .flatten()
                .map(Some)
                .ok_or_else(rejected)
        } else {
            Ok(self.account.clone())
        };
        let (parts, bytes) = req.into_parts();
        async move {
            if bytes.len() > MAX_HTTP_BYTES {
                return Err(rejected());
            }
            if let Some(account) = account? {
                let count = bytes.len();
                tokio::task::spawn_blocking(move || account(count))
                    .await
                    .map_err(|_| rejected())?
                    .map_err(|_| rejected())?;
            }
            let request = client
                .request(parts.method, parts.uri.to_string())
                .headers(parts.headers)
                .body(bytes)
                .build()
                .map_err(http_client::Error::permanent)?;
            let started = Instant::now();
            let mut observation = HttpObservation {
                id: uuid::Uuid::new_v4(),
                host: parts.uri.host().unwrap_or_default().to_owned(),
                started: Some(started),
                status: None,
                bytes: 0,
            };
            let response = client.execute(request).await.map_err(|error| {
                observation.finish("headers_failed");
                http_client::Error::transient(error)
            })?;
            let status = response.status();
            observation.status = Some(status.as_u16());
            // 只记状态码与主机名；请求体可能含正文或密钥，永不落日志。
            tracing::debug!(
                target: "perf",
                event = "llm_first_byte",
                http_request_id = %observation.id,
                host = observation.host,
                status = status.as_u16(),
                duration_ms = started.elapsed().as_millis() as u64,
            );
            let headers = response.headers().clone();
            if !status.is_success() {
                // Keep only status metadata. Provider error bodies may contain keys or book text.
                observation.finish("http_status");
                return Err(http_client::Error::non_success_with_details(
                    status,
                    headers,
                    String::new(),
                ));
            }
            if response
                .content_length()
                .is_some_and(|n| n > MAX_HTTP_BYTES as u64)
            {
                observation.finish("body_limit");
                return Err(rejected());
            }
            let body = response
                .bytes_stream()
                .map(Some)
                .chain(futures_util::stream::once(std::future::ready(None)))
                .scan(observation, |observation, chunk| {
                    let next = match chunk {
                        Some(Ok(bytes)) => {
                            observation.bytes = observation.bytes.saturating_add(bytes.len());
                            if observation.bytes > MAX_HTTP_BYTES {
                                observation.finish("body_limit");
                                Some(Err(rejected()))
                            } else {
                                Some(Ok(bytes))
                            }
                        }
                        Some(Err(error)) => {
                            observation.finish("body_failed");
                            Some(Err(http_client::Error::transient(error)))
                        }
                        None => {
                            observation.finish("body_complete");
                            None
                        }
                    };
                    std::future::ready(next)
                });
            let mut result = Response::new(Box::pin(body) as http_client::BoxedStream);
            *result.status_mut() = status;
            *result.headers_mut() = headers;
            Ok(result)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::test_support::Fixture;

    #[tokio::test]
    async fn reports_the_http_lifecycle_without_recording_payload_or_url_path() {
        let fixture = Fixture::raw(|_, _, _| (200, "text/plain", b"private-response".to_vec()));
        let (_guard, logs) = crate::logging::capture();
        let client = BoundedHttp::new(&fixture.endpoint).unwrap();
        let request = Request::builder()
            .method("POST")
            .uri(format!("{}/private-url", fixture.endpoint))
            .header("authorization", "Bearer private-token")
            .body(Bytes::from_static(b"private-request"))
            .unwrap();
        let mut body = client.send_streaming(request).await.unwrap().into_body();
        assert_eq!(
            body.next().await.unwrap().unwrap().as_ref(),
            b"private-response"
        );
        assert!(body.next().await.is_none());
        drop(body);

        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert!(output.contains("llm_first_byte"));
        assert_eq!(output.matches("llm_http_finished").count(), 1);
        assert!(output.contains("body_complete"));
        assert_eq!(output.matches("http_request_id=").count(), 2);
        assert!(!output.contains("private-"));
    }
    #[tokio::test]
    async fn reports_a_reader_drop_and_an_http_failure_once_each() {
        let fixture = Fixture::raw(|index, _, _| {
            if index == 1 {
                (429, "text/plain", b"private-provider-error".to_vec())
            } else {
                (200, "text/plain", b"private-response".to_vec())
            }
        });
        let (_guard, logs) = crate::logging::capture();
        let client = BoundedHttp::new(&fixture.endpoint).unwrap();
        let request = |path| {
            Request::builder()
                .uri(format!("{}/{path}", fixture.endpoint))
                .body(Bytes::new())
                .unwrap()
        };

        let body = client
            .send_streaming(request("partial"))
            .await
            .unwrap()
            .into_body();
        drop(body);
        assert!(client.send_streaming(request("rejected")).await.is_err());

        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert_eq!(output.matches("reader_closed").count(), 1);
        assert_eq!(output.matches("llm_request_failed").count(), 1);
        assert!(output.contains("http_status"));
        assert!(!output.contains("private-"));
    }
    #[tokio::test]
    async fn reports_connection_failure_with_no_response_status() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let peer = std::thread::spawn(move || {
            drop(listener.accept().unwrap());
        });
        let (_guard, logs) = crate::logging::capture();
        let client = BoundedHttp::new(&endpoint).unwrap();
        let request = Request::builder()
            .uri(format!("{endpoint}/private-url"))
            .body(Bytes::new())
            .unwrap();

        assert!(client.send_streaming(request).await.is_err());
        peer.join().unwrap();

        let logs = logs.lock().unwrap();
        let output = std::str::from_utf8(&logs).unwrap();
        assert_eq!(output.matches("llm_request_failed").count(), 1);
        assert!(output.contains("headers_failed"));
        assert!(!output.contains("llm_first_byte"));
        assert!(!output.contains("private-url"));
    }
}
