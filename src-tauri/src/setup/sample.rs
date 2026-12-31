//! The pinned IndexTTS licence is small enough to verify in memory. No cache or credentials.
use super::{EndpointProbe, PROBE_TIMEOUT, elapsed_ms, probe_client, reqwest};
use sha2::{Digest, Sha256};
use std::time::Instant;

const REVISION: &str = "acb7cf4233eb29d6288e1d6d76d5bc5ddf82284b";
const SIZE: usize = 1515;
const SHA256: &str = "7917ecfaf95a5ba7b4f45aa9a845ac931d79c90f39b7e711442dbc21c612560f";

pub(super) async fn probe(endpoint: &str) -> EndpointProbe {
    let start = Instant::now();
    let mut result = EndpointProbe {
        id: "custom".into(),
        endpoint: endpoint.into(),
        reachable: false,
        rate_limited: false,
        latency_ms: None,
        sample_verified: None,
    };
    if let Ok(client) = probe_client(PROBE_TIMEOUT) {
        let _ = tokio::time::timeout(PROBE_TIMEOUT, check(&client, &mut result, SHA256)).await;
    }
    result.latency_ms = result.reachable.then(|| elapsed_ms(start));
    result
}

async fn check(
    client: &reqwest::Client,
    result: &mut EndpointProbe,
    digest: &str,
) -> Result<(), reqwest::Error> {
    let url = sample_url(&result.endpoint);
    let head = client
        .head(&url)
        .header("accept-encoding", "identity")
        .send()
        .await?;
    let code = head.status().as_u16();
    result.reachable = true;
    if code == 429 {
        result.rate_limited = true;
        return Ok(());
    }
    let headers = head.headers();
    let commit = headers.get("x-repo-commit");
    if commit.is_some_and(|c| c != REVISION) {
        result.sample_verified = Some(false);
        return Ok(());
    }
    if (200..400).contains(&code)
        && commit.is_some()
        && (headers.contains_key("etag") || headers.contains_key("x-linked-etag"))
    {
        return Ok(());
    }
    result.sample_verified = Some(false);
    if !matches!(code, 200..=299 | 405 | 501) {
        return Ok(());
    }
    read_file(client, result, url, digest).await
}

fn sample_url(endpoint: &str) -> String {
    format!(
        "{}/yexiyue/talechime-resources/resolve/{REVISION}/indextts/frontend-v6/LICENSE-UNIDIC",
        endpoint.trim_end_matches('/')
    )
}

pub(super) async fn verify_file(
    client: &reqwest::Client,
    result: &mut EndpointProbe,
) -> Result<(), reqwest::Error> {
    read_file(client, result, sample_url(&result.endpoint), SHA256).await
}

async fn read_file(
    client: &reqwest::Client,
    result: &mut EndpointProbe,
    url: String,
    digest: &str,
) -> Result<(), reqwest::Error> {
    let response = client
        .get(url)
        .header("range", format!("bytes=0-{}", SIZE - 1))
        .header("accept-encoding", "identity")
        .send()
        .await?;
    match response.status().as_u16() {
        429 => {
            result.rate_limited = true;
            return Ok(());
        }
        200 => {}
        206 if response
            .headers()
            .get("content-range")
            .is_some_and(|v| v == format!("bytes 0-{}/{SIZE}", SIZE - 1).as_str()) => {}
        _ => return Ok(()),
    }
    if response
        .headers()
        .get("content-encoding")
        .is_some_and(|v| v != "identity")
    {
        return Ok(());
    }
    if response.content_length().is_some_and(|v| v != SIZE as u64) {
        return Ok(());
    }
    // Bound the application read even when the server omits Content-Length.
    use futures_util::TryStreamExt;
    use tokio::io::AsyncReadExt;
    let body = response.bytes_stream().map_err(std::io::Error::other);
    let mut reader = tokio_util::io::StreamReader::new(body).take((SIZE + 1) as u64);
    let mut bytes = Vec::with_capacity(SIZE + 1);
    result.sample_verified = Some(
        matches!(reader.read_to_end(&mut bytes).await, Ok(SIZE))
            && format!("{:x}", Sha256::digest(&bytes)) == digest,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn hanging_custom_head_never_starts_a_get() {
        let (endpoint, seen, task) = super::super::tests::serve(None).await;
        let mut result = EndpointProbe {
            id: "custom".into(),
            endpoint,
            reachable: false,
            sample_verified: None,
            latency_ms: None,
            rate_limited: false,
        };
        let client = probe_client(std::time::Duration::from_millis(300)).unwrap();
        assert!(
            check(&client, &mut result, SHA256)
                .await
                .unwrap_err()
                .is_timeout()
        );
        assert!(!result.reachable);
        assert!(seen.await.unwrap().starts_with("HEAD "));
        task.abort();
    }

    #[tokio::test]
    async fn sample_requires_exact_bytes_and_range_without_redirects_or_credentials() {
        let bytes = vec![b'x'; SIZE];
        let digest = format!("{:x}", Sha256::digest(&bytes));
        for (head, get, extra, len, verified) in [
            (405, 206, "Content-Range: bytes 0-1514/1515\r\n", SIZE, true),
            (501, 200, "", SIZE, true),
            (200, 200, "", SIZE, true),
            (
                200,
                206,
                "Content-Range: bytes 1-1515/1516\r\n",
                SIZE,
                false,
            ),
            (200, 200, "", SIZE + 1, false),
            (200, 200, "", 8, false),
            (200, 429, "", 0, false),
            (200, 302, "Location: http://127.0.0.1:1/\r\n", 0, false),
            (404, 0, "", 0, false),
            (429, 0, "", 0, false),
            (302, 0, "", 0, false),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let endpoint = format!("http://{}/prefix", listener.local_addr().unwrap());
            let task = tokio::spawn(async move {
                for (method, code) in [("head", head), ("get", get)] {
                    if code == 0 {
                        break;
                    }
                    let (mut socket, _) = listener.accept().await.unwrap();
                    let mut req = String::new();
                    while !req.ends_with("\r\n\r\n") {
                        req.push(socket.read_u8().await.unwrap() as char);
                    }
                    let req = req.to_ascii_lowercase();
                    assert!(req.starts_with(&format!(
                        "{method} /prefix/yexiyue/talechime-resources/resolve/{REVISION}/"
                    )));
                    assert!(!req.contains("authorization:"));
                    if method == "get" {
                        assert!(req.contains("range: bytes=0-1514"));
                    }
                    let body = if method == "head" {
                        String::new()
                    } else if len == 8 {
                        "<html />".into()
                    } else {
                        "x".repeat(len)
                    };
                    socket.write_all(format!("HTTP/1.1 {code} OK\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).as_bytes()).await.unwrap();
                }
            });
            let mut result = EndpointProbe {
                id: "custom".into(),
                endpoint,
                reachable: false,
                sample_verified: None,
                latency_ms: None,
                rate_limited: false,
            };
            check(&probe_client(PROBE_TIMEOUT).unwrap(), &mut result, &digest)
                .await
                .unwrap();
            assert_eq!(result.rate_limited, head == 429 || get == 429);
            assert_eq!(result.sample_verified.unwrap_or(false), verified);
            task.await.unwrap();
        }
    }
}
