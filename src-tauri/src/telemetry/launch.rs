//! One first-launch receipt, separate from the high-volume synthesis queue.
//! Store no API token, raw installation ID, arbitrary event properties or URLs.
#[cfg(test)]
mod tests;

use super::{Category, PostHogConfig, QueuedEvent, build_payload, http_client, now_ms};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::PathBuf, sync::Mutex, time::Duration};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const LIMIT: u64 = 1024;
const TTL: u64 = 86_400_000;
const DELAYS: &[u64] = &[0, 2, 10, 60, 300, 900, 3600, 21600, 43200];

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Pending {
    owner: String,
    uuid: String,
    app_version: String,
    timestamp: u64,
    cold_start_ms: u64,
    attempts: usize,
    retry_at: u64,
}

#[derive(Default)]
pub(super) struct Delivery {
    path: Option<PathBuf>,
    // Serialize local changes with withdrawal. Never hold this lock over network I/O.
    io: Mutex<()>,
    cancelled: CancellationToken,
}

fn valid_version(version: &str) -> bool {
    let numeric =
        |part: &str| part.bytes().all(|b| b.is_ascii_digit()) && part.parse::<u32>().is_ok();
    let (base, rc) = version
        .split_once("-rc.")
        .map_or((version, None), |(v, n)| (v, Some(n)));
    base.split('.').count() == 3 && base.split('.').all(numeric) && rc.is_none_or(numeric)
}

impl Delivery {
    pub(super) fn new(root: Option<PathBuf>) -> Self {
        Self {
            path: root.map(|p| p.join("first-launch-v1.json")),
            ..Self::default()
        }
    }

    fn clear(&self) {
        if let Some(path) = &self.path {
            super::clear_receipt(path);
        }
    }

    pub(super) fn revoke(&self) {
        self.cancelled.cancel();
        let _guard = self.io.lock().unwrap_or_else(|e| e.into_inner());
        self.clear();
    }

    fn persist(&self, pending: &Pending) {
        if let Some(path) = &self.path {
            // A read-only directory must not prevent the in-process attempt.
            let _ = crate::atomic_json::save(path, pending, Some(LIMIT));
        }
    }

    pub(super) fn prepare(
        &self,
        config: &PostHogConfig,
        id: &str,
        first: bool,
        cold_start_ms: u64,
    ) -> Option<Pending> {
        let _guard = self.io.lock().ok()?;
        if self.cancelled.is_cancelled() || id.trim().is_empty() {
            return None;
        }
        if let Some(path) = &self.path
            && path.with_extension("cleanup-pending").try_exists().ok()?
            && !super::clear_receipt(path)
        {
            return None;
        }
        let owner = format!(
            "{:x}",
            Sha256::digest(
                [
                    id,
                    super::app_channel(),
                    &config.capture_url,
                    &config.api_key
                ]
                .join("\0")
            )
        );
        let now = now_ms();
        if first {
            let item = Pending {
                owner,
                uuid: Uuid::new_v4().to_string(),
                app_version: env!("CARGO_PKG_VERSION").into(),
                timestamp: now,
                cold_start_ms,
                attempts: 0,
                retry_at: now,
            };
            self.persist(&item);
            return Some(item);
        }
        let file = fs::File::open(self.path.as_ref()?).ok()?;
        if file
            .metadata()
            .is_ok_and(|meta| meta.is_file() && meta.len() <= LIMIT)
            && let Ok(item) = serde_json::from_reader::<_, Pending>(file.take(LIMIT + 1))
            && item.owner == owner
            && Uuid::try_parse(&item.uuid).is_ok()
            && item.app_version.len() <= 40
            && valid_version(&item.app_version)
            && item.attempts < DELAYS.len()
            && item.timestamp <= now
            && now - item.timestamp < TTL
            && item.retry_at <= item.timestamp + TTL
        {
            return Some(item);
        }
        self.clear();
        None
    }

    pub(super) async fn deliver(&self, config: &PostHogConfig, id: &str, mut item: Pending) {
        let Ok(client) = http_client() else { return };
        let mut body = build_payload(
            &config.api_key,
            id,
            QueuedEvent {
                occurred_at: item.timestamp,
                event: "app_launched",
                category: Category::Analytics,
                properties: [
                    ("cold_start_ms".into(), json!(item.cold_start_ms)),
                    ("first_launch".into(), json!(true)),
                ]
                .into_iter()
                .collect(),
            },
        );
        body["uuid"] = json!(item.uuid);
        body["properties"]["app_version"] = json!(item.app_version);
        let expires = item.timestamp + TTL;
        while item.attempts < DELAYS.len() {
            let wait = item.retry_at.min(expires).saturating_sub(now_ms());
            tokio::select! {
                biased;
                _ = self.cancelled.cancelled() => return,
                _ = tokio::time::sleep(Duration::from_millis(wait)) => {}
            }
            if now_ms() >= expires {
                break;
            }
            {
                let Ok(_guard) = self.io.lock() else { return };
                if self.cancelled.is_cancelled() {
                    return;
                }
                item.attempts += 1;
                let delay = DELAYS.get(item.attempts).copied().unwrap_or_default();
                item.retry_at = (now_ms() + delay * 1000).min(expires);
                self.persist(&item);
            }
            let response = tokio::select! {
                biased;
                _ = self.cancelled.cancelled() => return,
                result = client.post(&config.capture_url).json(&body).send() => result,
            };
            if let Ok(response) = response {
                let status = response.status();
                if !status.is_server_error() && !matches!(status.as_u16(), 408 | 429) {
                    break;
                }
            }
        }
        let _guard = self.io.lock().unwrap_or_else(|err| err.into_inner());
        self.clear();
    }
}
