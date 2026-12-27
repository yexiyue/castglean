//! One bounded, nonblocking inbox per consent period. Persist facts before
//! reporting milestones, never persist an outbound queue.
use super::{
    cohort::{State, key},
    *,
};
use crate::{
    app_state::TelemetryPreferences,
    chapter_audio::listening,
    telemetry::{Category, TelemetryState},
};
use sea_orm::DatabaseConnection;
use std::{
    io::{ErrorKind, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::sync::mpsc;

const MAX_BYTES: u64 = 2 * 1024 * 1024;

struct Message {
    at: u64,
    signal: Signal,
}
struct Period {
    owner: String,
    tx: mpsc::Sender<Message>,
    active: Arc<AtomicBool>,
}
#[derive(Clone)]
pub(super) struct Local {
    pub path: PathBuf,
    pub io: Arc<Mutex<()>>,
}

impl Local {
    pub fn load(&self, owner: String, reopened: bool) -> Option<State> {
        let _guard = self.io.lock().ok()?;
        if reopened || !self.path.try_exists().ok()? {
            return Some(State::new(owner, reopened));
        }
        let file = std::fs::File::open(&self.path).ok()?;
        if file.metadata().ok()?.len() > MAX_BYTES {
            return None;
        }
        let state: State = serde_json::from_reader(file.take(MAX_BYTES + 1)).ok()?;
        if state.owner != owner {
            return Some(State::new(owner, reopened));
        }
        state.valid().then_some(state)
    }
    pub fn save(&self, active: &AtomicBool, state: &State) -> bool {
        let Ok(_guard) = self.io.lock() else {
            return false;
        };
        active.load(Ordering::Acquire)
            && crate::atomic_json::save(&self.path, state, Some(MAX_BYTES)).is_ok()
    }
    fn cleanup_marker(&self) -> PathBuf {
        self.path.with_extension("cleanup-pending")
    }
    pub fn clear(&self) -> bool {
        let _guard = self.io.lock().unwrap_or_else(|err| err.into_inner());
        let marker = self.cleanup_marker();
        if !remove_if_present(&self.path) {
            // A restart with consent already restored must still discard the old cohort.
            if crate::atomic_json::save(&marker, &true, None).is_err() {
                tracing::warn!(event = "clone_listening_cleanup_marker_failed");
            }
            return false;
        }
        remove_if_present(&marker)
    }
}

fn remove_if_present(path: &Path) -> bool {
    match std::fs::remove_file(path) {
        Ok(()) => true,
        Err(err) if err.kind() == ErrorKind::NotFound => true,
        Err(err) => {
            tracing::warn!(event = "clone_listening_cleanup_failed", kind = ?err.kind());
            false
        }
    }
}

pub(crate) struct Service {
    period: Mutex<Option<Period>>,
    local: Local,
    db: DatabaseConnection,
}
impl Service {
    pub(super) fn new(db: DatabaseConnection, path: PathBuf) -> Self {
        Self {
            db,
            local: Local {
                path,
                io: Default::default(),
            },
            period: Mutex::new(None),
        }
    }

    pub(in crate::telemetry) fn install(
        app: &tauri::AppHandle,
        telemetry: Arc<TelemetryState>,
        prefs: &TelemetryPreferences,
    ) {
        let Ok(root) = app.path().app_config_dir() else {
            return;
        };
        let Some(db) = app.try_state::<DatabaseConnection>() else {
            return;
        };
        let service = Self::new(db.inner().clone(), root.join("clone-listening-v1.json"));
        service.configure(&telemetry, prefs, false);
        app.manage(service);
    }
    pub(in crate::telemetry) fn sync(
        &self,
        state: &Arc<TelemetryState>,
        prefs: &TelemetryPreferences,
    ) {
        self.configure(state, prefs, true);
    }
    pub(super) fn configure(
        &self,
        state: &Arc<TelemetryState>,
        prefs: &TelemetryPreferences,
        changed: bool,
    ) {
        let mut guard = self.period.lock().unwrap_or_else(|err| err.into_inner());
        let owner = prefs
            .install_id
            .as_ref()
            .filter(|id| {
                !id.trim().is_empty()
                    && prefs.analytics_enabled
                    && !state.disabled_by_env
                    && state.config.is_some()
            })
            .map(|id| key("clone-listening-v1", id));
        let same_owner = guard.as_ref().map(|p| &p.owner) == owner.as_ref();
        if same_owner && owner.is_some() {
            state.sync(prefs);
            return;
        }
        if let Some(old) = guard.take() {
            old.active.store(false, Ordering::Release);
        }
        state.sync(prefs);
        // Leave the period empty on failure so the next sync retries before collecting.
        let reopened = !prefs.analytics_enabled
            || (changed && !same_owner)
            || match self.local.cleanup_marker().try_exists() {
                Ok(pending) => pending,
                Err(err) => {
                    tracing::warn!(event = "clone_listening_cleanup_check_failed", kind = ?err.kind());
                    return;
                }
            };
        if reopened && !self.local.clear() {
            return;
        }
        let Some(owner) = owner else { return };
        let (tx, rx) = mpsc::channel(64);
        let active = Arc::new(AtomicBool::new(true));
        *guard = Some(Period {
            owner: owner.clone(),
            tx,
            active: active.clone(),
        });
        let worker = Worker {
            local: self.local.clone(),
            db: self.db.clone(),
            telemetry: state.clone(),
            active,
            enabled_at: now_ms(),
        };
        tauri::async_runtime::spawn(worker.run(rx, owner, reopened));
    }

    pub(super) fn submit(&self, signal: Signal) {
        if let Ok(guard) = self.period.try_lock()
            && let Some(p) = guard.as_ref()
        {
            let _ = p.tx.try_send(Message {
                at: now_ms(),
                signal,
            });
        }
    }
}

struct Worker {
    local: Local,
    db: DatabaseConnection,
    telemetry: Arc<TelemetryState>,
    active: Arc<AtomicBool>,
    enabled_at: u64,
}

impl Worker {
    async fn save(&self, state: &State) -> bool {
        let local = self.local.clone();
        let active = self.active.clone();
        let state = state.clone();
        tokio::task::spawn_blocking(move || local.save(&active, &state))
            .await
            .unwrap_or(false)
    }
    async fn run(self, mut rx: mpsc::Receiver<Message>, owner: String, reopened: bool) {
        let local = self.local.clone();
        let Ok(Some(mut state)) =
            tokio::task::spawn_blocking(move || local.load(owner, reopened)).await
        else {
            return;
        };
        if (state.expire(now_ms()) || reopened) && !self.save(&state).await {
            return;
        }
        let mut dirty = false;
        let mut checkpoint = tokio::time::Instant::now();
        while self.active.load(Ordering::Acquire) {
            let remaining = state
                .started
                .filter(|_| state.tracking())
                .map(|at| (at + WINDOW).saturating_sub(now_ms()))
                .unwrap_or(WINDOW);
            let wait = if dirty {
                remaining.min(1000)
            } else {
                remaining
            };
            let message = tokio::select! {
                value = rx.recv() => match value {
                    Some(message) => message,
                    None => break,
                },
                _ = tokio::time::sleep(Duration::from_millis(wait)) => {
                    if (state.expire(now_ms()) || dirty) && !self.save(&state).await {
                        break;
                    }
                    checkpoint = tokio::time::Instant::now();
                    dirty = false;
                    continue;
                }
            };
            let mut at = message.at;
            if let Signal::Played(span) = &message.signal {
                if !span.valid(at) || span.ended_at - span.elapsed_ms < self.enabled_at as f64 {
                    continue;
                }
                at = span.ended_at as u64;
            }
            if state.expire(at) {
                if !self.save(&state).await {
                    break;
                }
                dirty = false;
            }
            if !state.tracking() && !matches!(message.signal, Signal::Created { .. }) {
                continue;
            }
            let played = matches!(message.signal, Signal::Played(_));
            let version = matches!(message.signal, Signal::Version(_));
            let spoken = if let Signal::Played(span) = &message.signal {
                listening::resolve(&self.db, &span.run_id, span.unit_index, &span.media_id).await
            } else {
                None
            };
            let events = state.handle(at, message.signal, spoken);
            // Coalesce ordinary ticks. Flush on idle, every five seconds,
            // and immediately for membership changes or any reportable fact.
            if played && events.is_empty() && checkpoint.elapsed() < Duration::from_secs(5) {
                dirty = true;
                continue;
            }
            if !played && events.is_empty() && !version {
                continue;
            }
            if !self.save(&state).await {
                break;
            }
            dirty = false;
            checkpoint = tokio::time::Instant::now();
            for event in events {
                self.telemetry.enqueue_at(
                    Category::Analytics,
                    event.name,
                    event.fields,
                    Some((at, Some(&self.active))),
                    None,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::PostHogConfig;

    #[tokio::test]
    async fn failed_revocation_blocks_reopening_and_retries_before_restoring_a_cohort() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cohort.json");
        let db = crate::database::open(&dir.path().join("test.sqlite"))
            .await
            .unwrap();
        let service = Service::new(db.clone(), path.clone());
        let marker = service.local.cleanup_marker();
        let mut prefs = TelemetryPreferences {
            install_id: Some("installation".into()),
            ..Default::default()
        };
        let config = PostHogConfig {
            api_key: "example".into(),
            capture_url: "https://invalid.test".into(),
        };
        let state = Arc::new(TelemetryState::new(false, Some(config), &prefs));

        // A directory forces remove_file to fail even when running as root.
        std::fs::create_dir(&path).unwrap();
        service.sync(&state, &prefs);
        assert_eq!(std::fs::read_to_string(&marker).unwrap(), "true");
        prefs.analytics_enabled = true;
        service.sync(&state, &prefs);
        assert!(service.period.lock().unwrap().is_none());
        assert!(marker.exists());

        // Simulate a restart after the old installation's file becomes accessible.
        std::fs::remove_dir(&path).unwrap();
        let owner = key("clone-listening-v1", "installation");
        let mut stale = State::new(owner.clone(), false);
        stale.started = Some(0);
        assert!(service.local.save(&AtomicBool::new(true), &stale));
        let restarted = Service::new(db, path);
        restarted.configure(&state, &prefs, false);
        assert!(!marker.exists());
        assert!(restarted.period.lock().unwrap().is_some());
        assert_eq!(restarted.local.load(owner, false).unwrap().started, None);
        prefs.analytics_enabled = false;
        restarted.sync(&state, &prefs);
        assert!(restarted.local.clear());
    }
}
