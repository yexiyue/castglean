use super::*;
use serde_json::Value;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::timeout,
};

const ID: &str = "fixture-install";

fn config(addr: &str) -> PostHogConfig {
    PostHogConfig {
        api_key: "fixture-key".into(),
        host: format!("http://{addr}"),
    }
}

async fn receive(listener: &TcpListener, status: u16) -> Value {
    let (socket, _) = listener.accept().await.unwrap();
    let mut stream = BufReader::new(socket);
    let mut size = None;
    loop {
        let mut line = String::new();
        assert!(stream.read_line(&mut line).await.unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        if let Some(n) = line.to_lowercase().strip_prefix("content-length: ") {
            size = Some(n.trim().parse::<usize>().unwrap());
        }
    }
    let mut bytes = vec![0; size.unwrap()];
    stream.read_exact(&mut bytes).await.unwrap();
    let response =
        format!("HTTP/1.1 {status} Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    stream
        .get_mut()
        .write_all(response.as_bytes())
        .await
        .unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
async fn retry_after_restart_preserves_original_receipt_and_stops_on_success() {
    let dir = tempfile::tempdir().unwrap();
    let new = || Delivery::new(Some(dir.path().into()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = config(&listener.local_addr().unwrap().to_string());
    let first = new();
    let item = first.prepare(&config, ID, true, 42).unwrap();
    let raw = fs::read_to_string(first.path.as_ref().unwrap()).unwrap();
    assert!(!raw.contains(ID) && !raw.contains(&config.api_key) && !raw.contains("http"));
    let original = timeout(Duration::from_secs(5), async {
        tokio::select! {
            value = receive(&listener, 429) => value,
            _ = first.deliver(&config, ID, item, || false) => panic!("missing launch"),
        }
    })
    .await
    .unwrap();
    let second = new();
    let mut pending = second.prepare(&config, ID, false, 777).unwrap();
    assert_eq!(pending.attempts, 1);
    pending.retry_at = now_ms();
    pending.app_version = "0.3.0".into();
    let (retry, _) = timeout(Duration::from_secs(5), async {
        tokio::join!(
            receive(&listener, 200),
            second.deliver(&config, ID, pending, || true)
        )
    })
    .await
    .unwrap();
    assert_eq!(original["event"], "app_launched");
    assert!(original["timestamp"].is_string());
    assert!(original["uuid"].is_string());
    for field in ["uuid", "timestamp", "distinct_id", "event"] {
        assert_eq!(original[field], retry[field]);
    }
    assert_eq!(original["properties"]["is_internal"], false);
    assert_eq!(retry["properties"]["is_internal"], true);
    assert_eq!(retry["properties"]["app_version"], "0.3.0");
    assert_eq!(retry["properties"]["first_launch"], true);
    assert_eq!(retry["properties"]["cold_start_ms"], 42);
    assert!(new().prepare(&config, ID, false, 0).is_none());
}

#[tokio::test]
async fn transient_status_retries_and_permanent_error_stops() {
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let config = config(&listener.local_addr().unwrap().to_string());
    let delivery = Delivery::new(Some(dir.path().into()));
    let item = delivery.prepare(&config, ID, true, 0).unwrap();
    let marked = std::cell::Cell::new(false);
    timeout(Duration::from_secs(8), async {
        tokio::join!(
            async {
                let mut first = receive(&listener, 503).await;
                assert_eq!(first["properties"]["is_internal"], false);
                marked.set(true);
                first["properties"]["is_internal"] = Value::Bool(true);
                assert_eq!(first, receive(&listener, 400).await);
            },
            delivery.deliver(&config, ID, item, || marked.get())
        );
    })
    .await
    .unwrap();
    assert!(!delivery.path.unwrap().exists());
}

#[tokio::test]
async fn revocation_while_offline_prevents_replay() {
    let dir = tempfile::tempdir().unwrap();
    let config = config("127.0.0.1:0");
    let delivery = Delivery::new(Some(dir.path().into()));
    let item = delivery.prepare(&config, ID, true, 0).unwrap();
    let path = delivery.path.as_ref().unwrap();
    tokio::join!(delivery.deliver(&config, ID, item, || false), async {
        timeout(Duration::from_secs(3), async {
            while delivery.prepare(&config, ID, false, 0).unwrap().attempts == 0 {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        delivery.revoke();
    });
    assert!(!path.exists());
    assert!(delivery.prepare(&config, ID, true, 0).is_none());
    assert!(
        Delivery::new(Some(dir.path().into()))
            .prepare(&config, ID, false, 0)
            .is_none()
    );
}

#[test]
fn discard_other_owner_project_expired_spent_and_corrupt_receipts() {
    let dir = tempfile::tempdir().unwrap();
    let delivery = Delivery::new(Some(dir.path().into()));
    let path = delivery.path.as_ref().unwrap();
    let cfg = config("localhost:1234");
    for case in 0..7 {
        let mut item = delivery.prepare(&cfg, ID, true, 40).unwrap();
        let mut next = cfg.clone();
        let mut owner = ID;
        match case {
            0 => owner = "different",
            1 => next.api_key = "different".into(),
            2 => item.timestamp -= TTL,
            3 => item.attempts = DELAYS.len(),
            4 => item.app_version = "not-a-version".into(),
            5 => item.uuid = "invalid".into(),
            _ => (),
        }
        if case == 6 {
            fs::write(path, b"{").unwrap();
        } else {
            delivery.persist(&item);
        }
        assert!(delivery.prepare(&next, owner, false, 0).is_none());
        assert!(!path.exists());
    }
}

#[test]
fn failed_cleanup_cannot_replay_on_reconsent() {
    let dir = tempfile::tempdir().unwrap();
    let config = config("localhost:1234");
    let delivery = Delivery::new(Some(dir.path().into()));
    let path = delivery.path.as_ref().unwrap();
    let item = delivery.prepare(&config, ID, true, 0).unwrap();
    fs::remove_file(path).unwrap();
    fs::create_dir(path).unwrap();
    delivery.revoke();
    let marker = path.with_extension("cleanup-pending");
    assert!(marker.exists());
    fs::remove_dir(path).unwrap();
    crate::atomic_json::save(path, &item, None).unwrap();
    let reopened = Delivery::new(Some(dir.path().into()));
    assert!(reopened.prepare(&config, ID, false, 0).is_none());
    assert!(!path.exists() && !marker.exists());
}
