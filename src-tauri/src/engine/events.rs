//! 模型资源的有序 Channel 与重连快照。任务身份和序号由宿主分配。
use super::{EngineState, ModelEntry, ResourceState};
use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};
use tauri::{Manager, ipc::Channel};

#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct ModelResourceUpdate {
    pub backend: String,
    pub model: String,
    pub task_id: u32,
    pub sequence: u32,
    pub state: ResourceState,
}
#[derive(Clone, Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ModelResourceMessage {
    /// Local speech inventory only. No availability claim until the snapshot.
    Inventory {
        checked: u32,
        total: u32,
    },
    Snapshot {
        entries: Vec<ModelEntry>,
        updates: Vec<ModelResourceUpdate>,
    },
    Update {
        update: ModelResourceUpdate,
    },
}
struct Subscriber {
    owner: String,
    channel: Channel<ModelResourceMessage>,
}
#[derive(Default)]
struct Stream {
    sequence: u32,
    next_subscription: u32,
    latest: HashMap<(String, String), ModelResourceUpdate>,
    subscribers: HashMap<u32, Subscriber>,
}
#[derive(Default)]
pub(crate) struct ModelStream(Mutex<Stream>);
impl ModelStream {
    pub fn sequence(&self) -> Result<u32, &'static str> {
        self.0
            .lock()
            .map(|stream| stream.sequence)
            .map_err(|_| "model stream unavailable")
    }
    pub fn clear(&self) {
        if let Ok(mut stream) = self.0.lock() {
            stream.latest.clear();
        }
    }
    pub fn disconnect(&self, owner: &str) {
        if let Ok(mut stream) = self.0.lock() {
            stream
                .subscribers
                .retain(|_, subscriber| subscriber.owner != owner);
        }
    }
    pub fn subscribe(
        &self,
        owner: String,
        channel: Channel<ModelResourceMessage>,
        mut entries: Vec<ModelEntry>,
        since: u32,
    ) -> Result<u32, String> {
        let mut stream = self.0.lock().map_err(|_| "model stream unavailable")?;
        if stream.subscribers.len() >= 16 {
            return Err("too many model subscriptions".into());
        }
        let id = stream
            .next_subscription
            .checked_add(1)
            .ok_or("subscription limit")?;
        for entry in &mut entries {
            if let Some(update) = stream
                .latest
                .get(&(entry.backend.clone(), entry.model.clone()))
                && update.sequence > since
            {
                entry.resource = update.state.clone();
            }
        }
        channel
            .send(ModelResourceMessage::Snapshot {
                entries,
                updates: stream.latest.values().cloned().collect(),
            })
            .map_err(|_| "model channel unavailable")?;
        stream.next_subscription = id;
        stream.subscribers.insert(id, Subscriber { owner, channel });
        Ok(id)
    }
    pub fn unsubscribe(&self, owner: &str, id: u32) {
        if let Ok(mut stream) = self.0.lock()
            && stream
                .subscribers
                .get(&id)
                .is_some_and(|s| s.owner == owner)
        {
            stream.subscribers.remove(&id);
        }
    }
    fn alias_update(id: &str, source: &ModelResourceUpdate) -> ModelResourceUpdate {
        ModelResourceUpdate {
            backend: super::designs::BACKEND.into(),
            model: id.into(),
            ..source.clone()
        }
    }
    fn publish(
        &self,
        mut update: ModelResourceUpdate,
        expected: Option<u32>,
        state: &EngineState,
    ) -> Result<u32, &'static str> {
        let mut stream = self.0.lock().map_err(|_| {
            tracing::warn!(
                event = "model_update_unavailable",
                backend = update.backend,
                model = update.model,
                task_id = expected,
                error_code = "stream_unavailable",
            );
            "model stream unavailable"
        })?;
        let key = (update.backend.clone(), update.model.clone());
        if let Some(task) = expected
            && !stream
                .latest
                .get(&key)
                .is_some_and(|last| last.task_id == task && last.state.active())
        {
            return Ok(task);
        }
        // File byte events may be buffered behind a later conversion stage.
        // They cannot turn conversion/verification back into network progress.
        if let Some(task) = expected
            && matches!(update.state, ResourceState::Downloading { .. })
            && stream.latest.get(&key).is_some_and(|last| {
                matches!(
                    last.state,
                    ResourceState::Preparing {
                        phase: super::PreparationPhase::Converting
                            | super::PreparationPhase::Verifying
                            | super::PreparationPhase::Publishing
                            | super::PreparationPhase::Cancelling,
                        ..
                    }
                )
            })
        {
            return Ok(task);
        }
        stream.sequence = stream.sequence.checked_add(1).ok_or_else(|| {
            tracing::warn!(
                event = "model_update_unavailable",
                backend = update.backend,
                model = update.model,
                task_id = expected,
                error_code = "sequence_exhausted",
            );
            "model sequence exhausted"
        })?;
        update.task_id = expected.unwrap_or(stream.sequence);
        update.sequence = stream.sequence;
        state.record_task_state(&update.backend, &update.model, update.state.clone());
        let task_id = update.task_id;
        let Stream {
            latest,
            subscribers,
            ..
        } = &mut *stream;
        // One journal record, two capability rows. Preserve the same task and
        // sequence fence so reconnects and late transfers cannot split them.
        let alias = super::designs::shared_designer(&key.0, &key.1)
            .map(|id| Self::alias_update(id, &update));
        for update in std::iter::once(update).chain(alias) {
            let key = (update.backend.clone(), update.model.clone());
            subscribers.retain(|_, subscriber| {
                subscriber
                    .channel
                    .send(ModelResourceMessage::Update {
                        update: update.clone(),
                    })
                    .is_ok()
            });
            latest.insert(key, update);
        }
        Ok(task_id)
    }
}
impl ModelResourceUpdate {
    pub(crate) fn publish(self, app: &tauri::AppHandle) -> Result<u32, &'static str> {
        let state = app.state::<EngineState>();
        state.model_stream.publish(self, None, &state)
    }
    pub(crate) fn publish_for(self, app: &tauri::AppHandle, task: u32) {
        let state = app.state::<EngineState>();
        // publish records its own failure with the resource and task identifiers.
        let _ = state.model_stream.publish(self, Some(task), &state);
    }
    pub(crate) fn progress(
        backend: &str,
        model: &str,
        downloaded: f64,
        total: f64,
        current_file: &str,
    ) -> Self {
        Self::state(
            backend,
            model,
            ResourceState::Downloading {
                downloaded_bytes: downloaded,
                total_bytes: total,
                current_file: Some(current_file.into()),
                bytes_per_second: None,
                remaining_seconds: None,
                stalled: false,
                activity: None,
            },
        )
    }
    pub(super) fn with_metrics(mut self, metrics: super::progress::DownloadMetrics) -> Self {
        if let ResourceState::Downloading {
            downloaded_bytes,
            total_bytes,
            bytes_per_second,
            remaining_seconds,
            stalled,
            activity,
            ..
        } = &mut self.state
        {
            *bytes_per_second = metrics.bytes_per_second;
            *remaining_seconds = metrics
                .bytes_per_second
                .filter(|rate| *rate > 0.0 && *total_bytes > *downloaded_bytes)
                .map(|rate| (*total_bytes - *downloaded_bytes) / rate);
            *stalled = metrics.stalled;
            *activity = metrics.activity.map(|mut detail| {
                detail.durable_bytes += (*downloaded_bytes - metrics.downloaded as f64).max(0.0);
                detail
            });
        }
        self
    }
    pub(crate) fn state(backend: &str, model: &str, state: ResourceState) -> Self {
        Self {
            backend: backend.into(),
            model: model.into(),
            state,
            task_id: 0,
            sequence: 0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    fn state() -> (tempfile::TempDir, EngineState) {
        let root = tempfile::tempdir().unwrap();
        let state = EngineState::new(
            root.path().join("settings.json"),
            root.path().join("cache"),
            root.path().join("data"),
            root.path().join("app-cache"),
        );
        (root, state)
    }
    fn capture() -> (
        Channel<ModelResourceMessage>,
        Arc<Mutex<Vec<serde_json::Value>>>,
    ) {
        let values = Arc::new(Mutex::new(Vec::new()));
        let sink = values.clone();
        (
            Channel::new(move |body| {
                sink.lock().unwrap().push(body.deserialize().unwrap());
                Ok(())
            }),
            values,
        )
    }
    fn downloading(bytes: f64) -> ModelResourceUpdate {
        ModelResourceUpdate::progress("moss", "nano", bytes, 100.0, "weights")
    }
    fn entry(resource: ResourceState) -> ModelEntry {
        ModelEntry {
            purpose: crate::engine::ModelPurpose::Speech,
            technical_spec: None,
            design: None,
            backend: "moss".into(),
            model: "nano".into(),
            name: "model".into(),
            compiled_devices: vec![],
            available_devices: vec![],
            voice_catalog: vec![],
            default_voice: String::new(),
            capabilities: super::super::ModelCapabilities {
                preset: false,
                reference_cloning: false,
                narration_style: false,
                style: false,
            },
            style_spec: None,
            voices: 0,
            resource,
            unavailable_reason: None,
        }
    }
    #[tokio::test]
    async fn static_http_plan_reaches_channel_and_reopens_offline() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let (root, state) = state();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/prefix", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for method in ["head", "get"] {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut request = String::new();
                while !request.ends_with("\r\n\r\n") {
                    request.push(socket.read_u8().await.unwrap() as char);
                }
                let request = request.to_ascii_lowercase();
                assert!(request.starts_with(&format!("{method} /prefix/owner/repo/resolve/")));
                assert!(!request.contains("authorization:"));
                let response = if method == "head" {
                    "HTTP/1.1 405 Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                } else {
                    "HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc"
                };
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        });
        let manifest = talechime::PinnedManifest {
            repo: "owner/repo",
            revision: "0123456789abcdef0123456789abcdef01234567",
            files: &[talechime::PinnedFile {
                name: "path/model.bin",
                size: 3,
                sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            }],
        };
        let client = talechime::Downloads::new(&talechime::DownloadConfig {
            cache_dir: root.path().join("hub"),
            endpoint: Some(endpoint),
            token: None,
        })
        .unwrap();
        let plan = manifest.plan(&client).await.unwrap();
        let (channel, values) = capture();
        let stream = &state.model_stream;
        stream
            .subscribe("static".into(), channel, vec![], 0)
            .unwrap();
        let task = stream
            .publish(
                ModelResourceUpdate::progress("local", "fixture", 0., 3., ""),
                None,
                &state,
            )
            .unwrap();
        let (tx, rx) = tokio::sync::watch::channel(Default::default());
        let forward = super::super::progress::forward(rx, |file, metrics, _| {
            let update = ModelResourceUpdate::progress(
                "local",
                "fixture",
                metrics.downloaded as f64,
                3.,
                file,
            )
            .with_metrics(metrics);
            stream.publish(update, Some(task), &state).unwrap();
        });
        let (result, ()) = tokio::join!(plan.prepare_observed(true, tx), forward);
        result.unwrap();
        server.await.unwrap();
        let ready = manifest.plan(&client).await.unwrap();
        assert!(ready.missing_identities().is_empty());
        let events = values.lock().unwrap();
        let last = &events.last().unwrap()["update"]["state"]["Downloading"];
        assert_eq!(last["activity"]["durable_bytes"], 3.0);
        assert_eq!(last["activity"]["phase"], "Publishing");
        assert!(!last.to_string().contains("127.0.0.1"));
    }

    /// Complete one fixed model in a disposable cache, without loading inference.
    #[tokio::test]
    #[ignore = "downloads 81 MB of real Bandit weights, requires isolated HF_HOME and HF_XET_CACHE"]
    async fn real_single_file_model_verifies_and_reopens_offline() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let endpoint = std::env::var("TALETWILL_PROBE_ENDPOINT")?;
        let plain = crate::download_sources::allow_plain_http(Some(&endpoint));
        assert!(
            crate::download_sources::known_source_id(Some(&endpoint)).is_some()
                || endpoint == "https://beta.hf-mirror.com"
        );
        let config = talechime::DownloadConfig {
            cache_dir: root.path().join("hub"),
            endpoint: Some(endpoint),
            token: None,
        };
        let downloads = talechime::Downloads::new(&config)?;
        let manifest = talechime::dialogue::DialogueIsolator::manifest();
        let plan = manifest.plan(&downloads).await?;
        assert_eq!(plan.inventory().missing_bytes, 80_780_627);
        let (tx, mut rx) = tokio::sync::watch::channel(talechime::TransferSnapshot::new());
        let started = std::time::Instant::now();
        let observe = async move {
            let mut first = false;
            let mut received = false;
            let mut phase = None;
            while rx.changed().await.is_ok() {
                let sample = rx.borrow_and_update().values().next().copied();
                if let Some(s) = sample {
                    let payload = s.network.is_some_and(|n| n > 0);
                    if phase != Some(s.phase) || (!first && s.covered > 0) || (!received && payload)
                    {
                        eprintln!(
                            "{:?} {:?} attempt={} payload={:?} covered={} verified={}",
                            started.elapsed(),
                            s.phase,
                            s.attempt,
                            s.network,
                            s.covered,
                            s.verified
                        );
                    }
                    received |= payload;
                    first |= s.covered > 0;
                    phase = Some(s.phase);
                }
            }
            assert!(received);
            assert_eq!(rx.borrow().values().next().unwrap().verified, 80_780_627);
        };
        tokio::time::timeout(std::time::Duration::from_secs(120), async {
            let (result, ()) = tokio::join!(plan.prepare_observed(plain, tx), observe);
            result
        })
        .await??;
        let offline = talechime::Downloads::new(&talechime::DownloadConfig {
            endpoint: Some("http://127.0.0.1:1".into()),
            ..config
        })?;
        let cached = manifest.plan(&offline).await?;
        assert!(cached.missing_identities().is_empty());
        cached
            .prepare_observed(plain, tokio::sync::watch::channel(Default::default()).0)
            .await?;
        Ok(())
    }

    /// Manual bounded network acceptance; never part of ordinary test runs.
    #[tokio::test]
    #[ignore = "downloads real MOSS Realtime bytes; bounded to 60 seconds"]
    async fn real_download_reaches_channel_with_rate_and_eta() {
        let (root, state) = state();
        let registry = talechime::Registry::with_downloads(
            Some(root.path().join("engine")),
            &talechime::DownloadConfig {
                cache_dir: root.path().join("hf-cache"),
                endpoint: std::env::var("TALETWILL_PROBE_ENDPOINT").ok(),
                token: None,
            },
        )
        .unwrap();
        let resolved = registry.resolve("moss", Some("realtime-1.7b")).unwrap();
        let total = registry
            .resource_status("moss", Some("realtime-1.7b"))
            .await
            .unwrap()
            .missing_bytes() as f64;
        let notified = Arc::new(tokio::sync::Notify::new());
        let sink = notified.clone();
        let start = std::time::Instant::now();
        let channel = Channel::new(move |body| {
            let value: serde_json::Value = body.deserialize()?;
            let resource = &value["update"]["state"]["Downloading"];
            let is_weight = resource["current_file"]
                .as_str()
                .is_some_and(|file| file.ends_with("model.safetensors"));
            let has_weight_bytes = resource["downloaded_bytes"]
                .as_f64()
                .is_some_and(|bytes| bytes >= (8 * 1024 * 1024) as f64);
            if is_weight
                && has_weight_bytes
                && resource["bytes_per_second"]
                    .as_f64()
                    .is_some_and(|v| v > 0.0)
                && resource["remaining_seconds"]
                    .as_f64()
                    .is_some_and(|v| v > 0.0)
            {
                tracing::debug!(
                    target: "perf",
                    event = "download_progress",
                    file = %resource["current_file"],
                    bytes = resource["downloaded_bytes"].as_f64().unwrap_or(0.0) as u64,
                    bytes_per_second = resource["bytes_per_second"].as_f64().unwrap_or(0.0) as u64,
                    remaining_seconds = resource["remaining_seconds"].as_f64().unwrap_or(0.0) as u64,
                );
                eprintln!("Channel {:?} {}", start.elapsed(), resource);
                sink.notify_one();
            }
            Ok(())
        });
        let stream = &state.model_stream;
        stream
            .subscribe("probe".into(), channel, vec![], 0)
            .unwrap();
        let task = stream
            .publish(
                ModelResourceUpdate::progress("moss", "realtime-1.7b", 0.0, total, ""),
                None,
                &state,
            )
            .unwrap();
        let (tx, rx) = tokio::sync::watch::channel(Default::default());
        let plan = resolved.resource_plan().await.unwrap();
        let operation = async {
            let forward = super::super::progress::forward(rx, |file, metrics, _| {
                let update = ModelResourceUpdate::progress(
                    "moss",
                    "realtime-1.7b",
                    metrics.downloaded as f64,
                    total,
                    file,
                )
                .with_metrics(metrics);
                stream.publish(update, Some(task), &state).unwrap();
            });
            let plain = crate::download_sources::allow_plain_http(
                std::env::var("TALETWILL_PROBE_ENDPOINT").ok().as_deref(),
            );
            tokio::join!(plan.prepare_observed(plain, tx), forward)
        };
        tokio::select! {
            () = notified.notified() => {},
            _ = tokio::time::sleep(std::time::Duration::from_secs(60)) => panic!("no weight download above 8 MiB with rate/ETA reached Channel within 60s"),
            result = operation => panic!("download ended before live metrics: {:?}", result.0),
        }
    }

    #[test]
    fn exhausted_model_sequence_leaves_the_previous_resource_state_intact() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        stream.publish(downloading(10.0), None, &state).unwrap();
        let previous = state.task_state("moss", "nano");
        stream.0.lock().unwrap().sequence = u32::MAX;

        assert_eq!(
            stream.publish(downloading(20.0), None, &state),
            Err("model sequence exhausted")
        );
        assert_eq!(state.task_state("moss", "nano"), previous);
    }

    #[test]
    fn conversion_rejects_buffered_network_metrics_and_cancel_fences_original_task() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        let task = stream.publish(downloading(10.0), None, &state).unwrap();
        let stage = ResourceState::Preparing {
            phase: super::super::PreparationPhase::Converting,
            component: "model.safetensors".into(),
            completed: 1.0,
            total: 2.0,
        };
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", stage.clone()),
                Some(task),
                &state,
            )
            .unwrap();
        stream
            .publish(downloading(100.0), Some(task), &state)
            .unwrap();
        assert_eq!(state.task_state("moss", "nano"), Some(stage));
        stream
            .publish(
                ModelResourceUpdate::state(
                    "moss",
                    "nano",
                    ResourceState::Preparing {
                        phase: super::super::PreparationPhase::Cancelling,
                        component: String::new(),
                        completed: 0.0,
                        total: 0.0,
                    },
                ),
                None,
                &state,
            )
            .unwrap();
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", ResourceState::Ready),
                Some(task),
                &state,
            )
            .unwrap();
        assert!(matches!(
            state.task_state("moss", "nano"),
            Some(ResourceState::Preparing {
                phase: super::super::PreparationPhase::Cancelling,
                ..
            })
        ));
    }
    #[test]
    fn paused_task_rejects_late_progress_and_resume_gets_a_new_identity() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        let original = stream.publish(downloading(12.0), None, &state).unwrap();
        let paused = ResourceState::Paused {
            downloaded_bytes: 12.0,
            total_bytes: 100.0,
            current_file: Some("weights".into()),
        };
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", paused.clone()),
                None,
                &state,
            )
            .unwrap();
        stream
            .publish(downloading(20.0), Some(original), &state)
            .unwrap();
        assert_eq!(state.task_state("moss", "nano"), Some(paused));
        let resumed = stream.publish(downloading(12.0), None, &state).unwrap();
        assert!(resumed > original);
        stream
            .publish(downloading(99.0), Some(original), &state)
            .unwrap();
        assert!(matches!(
            state.task_state("moss", "nano"),
            Some(ResourceState::Downloading {
                downloaded_bytes: 12.0,
                ..
            })
        ));
    }

    #[test]
    fn remaining_time_requires_measured_rate_and_remaining_bytes() {
        fn remaining(bytes: f64, rate: Option<f64>) -> Option<f64> {
            let update = downloading(bytes).with_metrics(super::super::progress::DownloadMetrics {
                downloaded: bytes as u64,
                bytes_per_second: rate,
                stalled: rate == Some(0.0),
                activity: None,
            });
            let ResourceState::Downloading {
                remaining_seconds, ..
            } = update.state
            else {
                panic!("downloading expected")
            };
            remaining_seconds
        }
        assert_eq!(remaining(25.0, Some(10.0)), Some(7.5));
        assert_eq!(remaining(25.0, None), None);
        assert_eq!(remaining(25.0, Some(0.0)), None);
        assert_eq!(remaining(100.0, Some(10.0)), None);
    }
    #[test]
    fn shared_design_and_speech_rows_follow_one_fenced_transfer() {
        let (_root, state) = state();
        let &(engine, backend, model) =
            talechime::Registry::shared_design_models().first().unwrap();
        let stream = &state.model_stream;
        let task = stream
            .publish(
                ModelResourceUpdate::progress(backend, model, 10., 100., "weights"),
                None,
                &state,
            )
            .unwrap();
        assert_eq!(state.active_preparations(), Ok(1));
        let (channel, values) = capture();
        let mut shared = entry(ResourceState::Ready);
        shared.backend = super::super::designs::BACKEND.into();
        shared.model = engine.into();
        stream
            .subscribe("main".into(), channel, vec![shared], 0)
            .unwrap();
        stream
            .publish(
                ModelResourceUpdate::state(backend, model, ResourceState::Ready),
                Some(task),
                &state,
            )
            .unwrap();
        assert_eq!(state.active_preparations(), Ok(0));
        assert!(
            stream
                .publish(
                    ModelResourceUpdate::progress(backend, model, 20., 100., "weights"),
                    Some(task),
                    &state
                )
                .is_ok()
        );
        let values = values.lock().unwrap();
        assert_eq!(values.len(), 3);
        assert_eq!(
            values[0]["entries"][0]["resource"]["Downloading"]["downloaded_bytes"],
            10.
        );
        assert_eq!(values[1]["update"]["task_id"], task);
        assert_eq!(values[2]["update"]["task_id"], task);
        assert_eq!(values[2]["update"]["model"], engine);
        assert_eq!(values[2]["update"]["state"], "Ready");
    }

    #[test]
    fn reconnect_snapshot_covers_updates_racing_inventory_and_orders_later_delivery() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        let since = stream.sequence().unwrap();
        let task = stream.publish(downloading(40.0), None, &state).unwrap();
        let (channel, values) = capture();
        stream
            .subscribe(
                "main".into(),
                channel,
                vec![entry(ResourceState::Missing {
                    missing_bytes: 100.0,
                })],
                since,
            )
            .unwrap();
        stream
            .publish(downloading(55.0), Some(task), &state)
            .unwrap();
        let values = values.lock().unwrap();
        assert_eq!(values[0]["type"], "snapshot");
        assert_eq!(
            values[0]["entries"][0]["resource"]["Downloading"]["downloaded_bytes"],
            40.0
        );
        assert_eq!(values[1]["type"], "update");
        assert!(
            values[1]["update"]["sequence"].as_u64() > values[0]["updates"][0]["sequence"].as_u64()
        );
    }
    #[test]
    fn terminal_state_cannot_be_revived_and_old_tasks_cannot_overwrite_retries() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        let old = stream.publish(downloading(0.0), None, &state).unwrap();
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", ResourceState::Ready),
                Some(old),
                &state,
            )
            .unwrap();
        let terminal = stream.sequence().unwrap();
        stream
            .publish(downloading(99.0), Some(old), &state)
            .unwrap();
        assert_eq!(stream.sequence().unwrap(), terminal);
        let new = stream.publish(downloading(0.0), None, &state).unwrap();
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", ResourceState::Ready),
                Some(old),
                &state,
            )
            .unwrap();
        assert_eq!(stream.sequence().unwrap(), new);
        assert!(matches!(
            state.task_state("moss", "nano"),
            Some(ResourceState::Downloading { .. })
        ));
    }
    #[test]
    fn disk_snapshot_is_not_overridden_by_historic_terminal_state() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        stream
            .publish(
                ModelResourceUpdate::state("moss", "nano", ResourceState::Ready),
                None,
                &state,
            )
            .unwrap();
        let since = stream.sequence().unwrap();
        let (channel, values) = capture();
        stream
            .subscribe(
                "main".into(),
                channel,
                vec![entry(ResourceState::Missing {
                    missing_bytes: 100.0,
                })],
                since,
            )
            .unwrap();
        assert!(
            values.lock().unwrap()[0]["entries"][0]["resource"]
                .get("Missing")
                .is_some()
        );
    }
    #[test]
    fn unsubscribe_is_owner_scoped_and_disconnected_subscribers_do_not_consume_budget() {
        let (_root, state) = state();
        let stream = &state.model_stream;
        let (channel, _) = capture();
        let id = stream.subscribe("main".into(), channel, vec![], 0).unwrap();
        stream.unsubscribe("other", id);
        assert_eq!(stream.0.lock().unwrap().subscribers.len(), 1);
        stream.disconnect("main");
        assert!(stream.0.lock().unwrap().subscribers.is_empty());
        let dead = Channel::new(|_| Err(tauri::Error::Io(std::io::Error::other("closed"))));
        assert!(stream.subscribe("main".into(), dead, vec![], 0).is_err());
        assert!(stream.0.lock().unwrap().subscribers.is_empty());
    }
}
