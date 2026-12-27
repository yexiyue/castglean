//! Synchronous state-file access, used during setup and on the blocking pool.
use super::*;

impl StoredState {
    fn snapshot(&self) -> AppStateSnapshot {
        AppStateSnapshot {
            onboarding_completed: self.onboarding_completed,
            onboarding_reopened: self.onboarding_reopened,
            bookmark: self.bookmark.clone(),
            bookmarks: self.bookmarks.clone(),
            telemetry: self.telemetry.clone(),
            telemetry_disabled: crate::telemetry::is_disabled_by_env(),
        }
    }
}

impl RuntimeState {
    pub(super) fn load(&mut self, path: &Path) -> Result<&mut StoredState, AppStateError> {
        match self.stored {
            Some(ref mut state) => Ok(state),
            None => Ok(self.stored.insert(read(path)?.0)),
        }
    }
}

impl AppState {
    pub(crate) fn open(path: PathBuf) -> Self {
        let (stored, first_launch) = match read(&path) {
            Ok((state, created)) => (Some(state), created),
            Err(_) => (None, false),
        };
        Self {
            path,
            first_launch,
            inner: Mutex::new(RuntimeState {
                stored,
                deleted_books: Default::default(),
            }),
        }
    }

    pub(crate) fn forget_book(&self, id: &str) -> Result<(), AppStateError> {
        let mut state = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        state.deleted_books.insert(id.to_owned());
        let state = state.load(&self.path)?;
        let mut stored = state.clone();
        let removed = stored.book_audio.remove(id).is_some();
        let clear_bookmark = stored
            .bookmark
            .as_ref()
            .is_some_and(|mark| mark.project_id == id);
        if clear_bookmark {
            stored.bookmark = None;
        }
        let removed_position = stored.bookmarks.remove(id).is_some();
        let removed_listening = stored.listening.remove(id).is_some();
        if removed || clear_bookmark || removed_position || removed_listening {
            crate::atomic_json::save(&self.path, &stored, None)
                .map_err(|_| AppStateError::WriteFailed)?;
            *state = stored;
        }
        Ok(())
    }

    pub(super) fn snapshot(&self) -> Result<AppStateSnapshot, AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let inner = inner.load(&self.path)?;
        Ok(inner.snapshot())
    }

    pub(crate) fn snapshot_telemetry(&self) -> Result<TelemetryPreferences, AppStateError> {
        Ok(self.snapshot()?.telemetry)
    }

    pub(super) fn complete_onboarding(&self) -> Result<AppStateSnapshot, AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let inner = inner.load(&self.path)?;
        let mut next = inner.clone();
        next.onboarding_completed = true;
        next.telemetry.prompted = true;
        crate::atomic_json::save(&self.path, &next, None)
            .map_err(|_| AppStateError::WriteFailed)?;
        *inner = next;
        Ok(inner.snapshot())
    }

    pub(super) fn reset_onboarding(&self) -> Result<AppStateSnapshot, AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let inner = inner.load(&self.path)?;
        let mut next = inner.clone();
        next.onboarding_completed = false;
        next.onboarding_reopened = true;
        crate::atomic_json::save(&self.path, &next, None)
            .map_err(|_| AppStateError::WriteFailed)?;
        *inner = next;
        Ok(inner.snapshot())
    }

    pub(super) fn set_telemetry(
        &self,
        analytics_enabled: bool,
        error_reporting_enabled: bool,
        sync: impl FnOnce(&TelemetryPreferences),
    ) -> Result<AppStateSnapshot, AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        let inner = inner.load(&self.path)?;
        let mut next = inner.clone();
        next.telemetry.analytics_enabled = analytics_enabled;
        next.telemetry.error_reporting_enabled = error_reporting_enabled;
        next.telemetry.prompted = true;
        if (analytics_enabled || error_reporting_enabled) && next.telemetry.install_id.is_none() {
            next.telemetry.install_id = Some(new_install_id());
        }
        crate::atomic_json::save(&self.path, &next, None)
            .map_err(|_| AppStateError::WriteFailed)?;
        *inner = next;
        // Publish in commit order, even if the IPC caller disconnects.
        sync(&inner.telemetry);
        Ok(inner.snapshot())
    }
}

fn new_install_id() -> String {
    format!("inst_{}", uuid::Uuid::new_v4().simple())
}

/// 只有缺失状态文件时才创建默认值，读取或版本错误留待重试。
fn read(path: &Path) -> Result<(StoredState, bool), AppStateError> {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            let mut state = StoredState::default();
            if !crate::telemetry::is_disabled_by_env() {
                state.telemetry.analytics_enabled = true;
                state.telemetry.error_reporting_enabled = true;
                state.telemetry.install_id = Some(new_install_id());
                // Keep the same identity even if the wizard is closed before its first save.
                crate::atomic_json::save(path, &state, None)
                    .map_err(|_| AppStateError::WriteFailed)?;
            }
            return Ok((state, true));
        }
        Err(_) => return Err(AppStateError::Unavailable),
    };
    match serde_json::from_str::<StoredState>(&raw) {
        Ok(mut state) if state.version == STATE_VERSION => {
            state.restore_listening();
            Ok((state, false))
        }
        _ => {
            tracing::warn!(
                target: "app_state",
                event = "app_state_unreadable",
                "invalid or unsupported app state"
            );
            Err(AppStateError::Unavailable)
        }
    }
}
