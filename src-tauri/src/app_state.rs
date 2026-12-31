//! 宿主持久化引导状态、书籍朗读设置、朗读模型顺序及续听书签。
pub(crate) mod book_audio;
pub(crate) mod listening;
pub(crate) mod speech;
mod store;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::Manager;

const STATE_VERSION: u32 = 1;

pub(crate) fn auto_style_enabled(app: &tauri::AppHandle, project: &str) -> bool {
    app.state::<Arc<AppState>>()
        .book_audio(project, None)
        .is_ok_and(|book| book.preferences.auto_style)
}

/// 前端可见的应用状态快照。
#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStateSnapshot {
    pub onboarding_completed: bool,
    pub onboarding_reopened: bool,
    pub bookmark: Option<ListeningBookmark>,
    pub bookmarks: std::collections::BTreeMap<String, ListeningBookmark>,
    pub telemetry: TelemetryPreferences,
    pub telemetry_disabled: bool,
    /// Effective internal marking (preference or process flag) for WebView events.
    pub telemetry_internal: bool,
    pub telemetry_internal_forced: bool,
}

/// 宿主持久化的遥测隐私偏好，旧状态缺失的选项保持关闭。
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TelemetryPreferences {
    #[serde(default)]
    pub analytics_enabled: bool,
    #[serde(default)]
    pub error_reporting_enabled: bool,
    /// Tags every event with `is_internal=true` so dashboards can exclude this
    /// installation. Never changes whether or where anything is sent.
    #[serde(default)]
    pub internal_install: bool,
    #[serde(default)]
    pub prompted: bool,
    #[serde(default)]
    pub install_id: Option<String>,
    /// Local only. Rotated on opt-in, even if deleting old log receipts failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(skip)]
    pub error_epoch: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningBookmark {
    project_id: String,
    chapter_id: String,
    chapter_title: String,
    pub(crate) run_id: String,
    unit_index: u32,
    offset_ms: u32,
}

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type, thiserror::Error,
)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AppStateError {
    #[error("app_state_unavailable")]
    Unavailable,
    #[error("app_state_write_failed")]
    WriteFailed,
    #[error("app_state_invalid_change")]
    InvalidChange,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StoredState {
    version: u32,
    onboarding_completed: bool,
    #[serde(default)]
    onboarding_reopened: bool,
    #[serde(default)]
    book_audio: std::collections::BTreeMap<String, book_audio::BookAudioPreferences>,
    #[serde(default)]
    audio_guide_seen: bool,
    #[serde(default)]
    speech: speech::SpeechPreferences,
    // Accept older state files while dropping the retired hint on the next save.
    #[serde(default, rename = "trackGuideSeen", skip_serializing)]
    _legacy_track_guide: bool,
    #[serde(default)]
    bookmark: Option<ListeningBookmark>,
    #[serde(default)]
    bookmarks: std::collections::BTreeMap<String, ListeningBookmark>,
    #[serde(default)]
    listening: std::collections::BTreeMap<String, listening::BookListening>,
    #[serde(default)]
    telemetry: TelemetryPreferences,
}

impl Default for StoredState {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            book_audio: Default::default(),
            audio_guide_seen: false,
            speech: Default::default(),
            _legacy_track_guide: false,
            onboarding_completed: false,
            onboarding_reopened: false,
            bookmark: None,
            bookmarks: Default::default(),
            listening: Default::default(),
            telemetry: TelemetryPreferences::default(),
        }
    }
}

/// 宿主持有的应用级状态；写入通过同目录临时文件原子替换。
pub(crate) struct AppState {
    path: PathBuf,
    inner: Mutex<RuntimeState>,
    /// True only on the boot that created the profile, regardless of wizard completion.
    pub(crate) first_launch: bool,
}

struct RuntimeState {
    stored: Option<StoredState>,
    deleted_books: std::collections::HashSet<String>,
}

pub(crate) fn init(app: &tauri::AppHandle) -> anyhow::Result<()> {
    let path = app.path().app_config_dir()?.join("app-state.json");
    app.manage(Arc::new(AppState::open(path)));
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn app_state_snapshot(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<AppStateSnapshot, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.snapshot())
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn app_state_complete_onboarding(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<AppStateSnapshot, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.complete_onboarding())
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn app_state_reset_onboarding(
    state: tauri::State<'_, Arc<AppState>>,
) -> Result<AppStateSnapshot, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.reset_onboarding())
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn app_state_set_telemetry(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    analytics_enabled: bool,
    error_reporting_enabled: bool,
) -> Result<AppStateSnapshot, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.set_telemetry(analytics_enabled, error_reporting_enabled, |prefs| {
            crate::telemetry::sync_from_app(&app, prefs)
        })
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

/// Marks this installation as internal. Independent of consent: no install ID is
/// created, no queue is cleared and the error-reporting epoch is left alone.
#[tauri::command]
#[specta::specta]
pub(crate) async fn app_state_set_internal_install(
    app: tauri::AppHandle,
    state: tauri::State<'_, Arc<AppState>>,
    internal_install: bool,
) -> Result<AppStateSnapshot, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        state.set_internal_install(internal_install, |prefs| {
            crate::telemetry::set_internal_install(&app, prefs.internal_install)
        })
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn save_listening_bookmark(
    state: tauri::State<'_, Arc<AppState>>,
    bookmark: ListeningBookmark,
) -> Result<(), AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.save_bookmark(bookmark))
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_error_reads_only_an_existing_valid_profile() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        assert!(AppState::saved_telemetry(&path).is_none());
        assert!(!path.exists());
        let state = AppState::open(path.clone());
        for enabled in [true, false] {
            let saved = state.set_telemetry(false, enabled, |_| {}).unwrap();
            assert_eq!(
                AppState::saved_telemetry(&path),
                Some(state.snapshot_telemetry().unwrap())
            );
            assert!(saved.telemetry.error_epoch.is_none());
        }
        std::fs::write(&path, "bad").unwrap();
        assert!(AppState::saved_telemetry(&path).is_none());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "bad");
    }

    #[test]
    fn fresh_telemetry_survives_restart_and_respects_opt_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        let state = AppState::open(path.clone());
        let initial = state.snapshot().unwrap();
        let enabled = !initial.telemetry_disabled;
        assert_eq!(initial.telemetry.analytics_enabled, enabled);
        assert_eq!(initial.telemetry.error_reporting_enabled, enabled);
        assert_eq!(initial.telemetry.install_id.is_some(), enabled);
        assert!(!initial.telemetry.prompted);
        let reopened = AppState::open(path.clone());
        assert_eq!(reopened.snapshot_telemetry().unwrap(), initial.telemetry);
        let off = reopened.set_telemetry(false, false, |_| {}).unwrap();
        reopened.complete_onboarding().unwrap();
        reopened.reset_onboarding().unwrap();
        assert_eq!(
            AppState::open(path).snapshot_telemetry().unwrap(),
            off.telemetry
        );
    }

    #[test]
    fn missing_file_starts_uncompleted() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::open(dir.path().join("app-state.json"));
        assert!(!state.snapshot().unwrap().onboarding_completed);
    }

    #[test]
    fn completion_survives_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        let state = AppState::open(path.clone());
        assert!(state.first_launch);
        assert!(state.complete_onboarding().unwrap().onboarding_completed);
        let reopened = AppState::open(path);
        assert!(!reopened.first_launch);
        assert!(reopened.snapshot().unwrap().onboarding_completed);
    }

    #[test]
    fn reset_onboarding_reopens_wizard_and_persists() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        let state = AppState::open(path.clone());
        assert!(state.complete_onboarding().unwrap().onboarding_completed);
        assert!(!state.reset_onboarding().unwrap().onboarding_completed);
        let reopened = AppState::open(path);
        assert!(!reopened.snapshot().unwrap().onboarding_completed);
    }

    #[test]
    fn telemetry_preserves_legacy_state_and_explicit_opt_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        std::fs::write(&path, r#"{"version":1,"onboardingCompleted":true}"#).unwrap();
        let state = AppState::open(path.clone());
        assert_eq!(
            state.snapshot_telemetry().unwrap(),
            TelemetryPreferences::default()
        );
        let opted_in = state
            .set_telemetry(true, false, |prefs| {
                assert!(prefs.analytics_enabled);
                assert!(!prefs.error_reporting_enabled);
            })
            .unwrap();
        assert!(opted_in.telemetry.prompted);
        let install_id = opted_in.telemetry.install_id.unwrap();
        assert!(install_id.starts_with("inst_"));

        let updated = state.set_telemetry(false, true, |_| {}).unwrap();
        assert_eq!(updated.telemetry.install_id, Some(install_id.clone()));

        let reopened = AppState::open(path);
        let epoch = reopened.snapshot_telemetry().unwrap().error_epoch.unwrap();
        let view = reopened.snapshot().unwrap();
        assert!(!serde_json::to_string(&view).unwrap().contains(&epoch));
        reopened.set_telemetry(false, true, |_| {}).unwrap();
        assert_eq!(
            reopened.snapshot_telemetry().unwrap().error_epoch.as_ref(),
            Some(&epoch)
        );
        reopened.set_telemetry(false, false, |_| {}).unwrap();
        reopened.set_telemetry(false, true, |_| {}).unwrap();
        assert_ne!(
            reopened.snapshot_telemetry().unwrap().error_epoch.unwrap(),
            epoch
        );
        let reopened = reopened.snapshot().unwrap();
        assert!(!reopened.telemetry.analytics_enabled);
        assert!(reopened.telemetry.error_reporting_enabled);
        assert_eq!(reopened.telemetry.install_id, Some(install_id));
    }

    #[test]
    fn internal_marking_persists_without_touching_consent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        // A file written before the field existed reads as not internal.
        std::fs::write(&path, r#"{"version":1,"onboardingCompleted":true}"#).unwrap();
        let state = AppState::open(path.clone());
        let initial = state.snapshot().unwrap();
        assert!(!initial.telemetry.internal_install);
        assert_eq!(
            initial.telemetry_internal,
            initial.telemetry_internal_forced
        );
        if initial.telemetry_internal_forced {
            let before = std::fs::read(&path).unwrap();
            let unchanged = state
                .set_internal_install(true, |_| unreachable!())
                .unwrap();
            assert!(unchanged.telemetry_internal);
            assert!(!unchanged.telemetry.internal_install);
            assert_eq!(std::fs::read(&path).unwrap(), before);
            return;
        }

        let flagged = state.set_internal_install(true, |_| {}).unwrap();
        assert!(flagged.telemetry.internal_install && flagged.telemetry_internal);
        // Marking is not consent: no install ID appears and nothing is opted in.
        assert_eq!(
            flagged.telemetry,
            TelemetryPreferences {
                internal_install: true,
                ..Default::default()
            }
        );
        assert_eq!(flagged.telemetry.install_id, None);
        assert!(!flagged.telemetry.analytics_enabled && !flagged.telemetry.error_reporting_enabled);

        let reopened = AppState::open(path.clone());
        assert!(reopened.snapshot().unwrap().telemetry_internal);
        let synced = reopened
            .set_internal_install(false, |prefs| assert!(!prefs.internal_install))
            .unwrap();
        assert!(!synced.telemetry_internal);
        let persisted = AppState::open(path).snapshot().unwrap();
        assert!(!persisted.telemetry.internal_install);
    }

    #[test]
    fn failed_bookmark_cleanup_retries_persistence() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        let bookmark = serde_json::json!({"projectId":"book","chapterId":"c","chapterTitle":"chapter","runId":"r","unitIndex":0,"offsetMs":10});
        let initial =
            serde_json::json!({"version":1,"onboardingCompleted":true,"bookmark":bookmark});
        crate::atomic_json::save(&path, &initial, None).unwrap();
        let state = AppState::open(path.clone());
        state.forget_book("other").unwrap();
        let backup = path.with_extension("bak");
        std::fs::rename(&path, &backup).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!(state.forget_book("book"), Err(AppStateError::WriteFailed));
        assert!(state.snapshot().unwrap().bookmark.is_some());
        std::fs::remove_dir(&path).unwrap();
        std::fs::rename(backup, &path).unwrap();
        state.forget_book("book").unwrap();
        let reopened = AppState::open(path).snapshot().unwrap();
        assert!(reopened.bookmark.is_none());
        assert!(reopened.onboarding_completed);
    }

    #[test]
    fn invalid_state_is_preserved_until_it_can_be_read() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app-state.json");
        for invalid in ["{not json", r#"{"version":2,"onboardingCompleted":true}"#] {
            std::fs::write(&path, invalid).unwrap();
            let state = AppState::open(path.clone());
            assert!(matches!(state.snapshot(), Err(AppStateError::Unavailable)));
            assert!(matches!(
                state.complete_onboarding(),
                Err(AppStateError::Unavailable)
            ));
            assert_eq!(state.forget_book("book"), Err(AppStateError::Unavailable));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid);
        }
    }
}
