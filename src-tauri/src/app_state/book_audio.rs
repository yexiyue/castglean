//! Book-wide listening defaults. Generation requests still freeze their own input.
use super::{AppState, AppStateError};
use crate::chapter_audio::{ChapterAudioDeviceChoice, ChapterAudioMode};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::Manager;
use tauri_specta::Event;

#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
/// A book ID invalidates its preferences; None invalidates the application-wide guide.
pub(crate) struct BookAudioChanged(pub Option<String>);

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PlaybackMode {
    #[default]
    Continuous,
    Chapter,
}

fn default_auto_style() -> bool {
    true
}

fn default_mode_configured() -> bool {
    true
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookAudioPreferences {
    #[serde(default = "default_auto_style")]
    pub(crate) auto_style: bool,
    #[serde(default)]
    pub(crate) playback: PlaybackMode,
    pub(crate) mode: Option<ChapterAudioMode>,
    pub(crate) device: Option<ChapterAudioDeviceChoice>,
    #[serde(default = "default_mode_configured")]
    pub(crate) mode_configured: bool,
}

impl Default for BookAudioPreferences {
    fn default() -> Self {
        Self {
            auto_style: default_auto_style(),
            playback: PlaybackMode::default(),
            mode: None,
            device: None,
            mode_configured: false,
        }
    }
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookAudioSettings {
    pub(crate) preferences: BookAudioPreferences,
    guide_seen: bool,
}

#[derive(Deserialize, specta::Type)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub(crate) enum BookAudioChange {
    AutoStyle(bool),
    Mode(ChapterAudioMode),
    Playback(PlaybackMode),
    Device(Option<ChapterAudioDeviceChoice>),
    ConfirmMode,
    DismissGuide,
}

impl AppState {
    pub(crate) fn book_audio(
        &self,
        id: &str,
        change: Option<BookAudioChange>,
    ) -> Result<BookAudioSettings, AppStateError> {
        let mut state = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        if state.deleted_books.contains(id) {
            return Err(AppStateError::Unavailable);
        }
        let state = state.load(&self.path)?;
        if let Some(change) = change {
            let mut next = state.clone();
            match change {
                BookAudioChange::AutoStyle(enabled) => {
                    next.book_audio.entry(id.to_owned()).or_default().auto_style = enabled;
                }
                BookAudioChange::Playback(playback) => {
                    next.book_audio.entry(id.to_owned()).or_default().playback = playback;
                }
                BookAudioChange::Mode(mode) => {
                    let entry = next.book_audio.entry(id.to_owned()).or_default();
                    entry.mode = Some(mode);
                    entry.mode_configured = true;
                }
                BookAudioChange::Device(device) => {
                    next.book_audio.entry(id.to_owned()).or_default().device = device
                }
                BookAudioChange::ConfirmMode => {
                    next.book_audio
                        .entry(id.to_owned())
                        .or_default()
                        .mode_configured = true;
                }
                BookAudioChange::DismissGuide => next.audio_guide_seen = true,
            }
            crate::atomic_json::save(&self.path, &next, None)
                .map_err(|_| AppStateError::WriteFailed)?;
            *state = next;
        }
        Ok(BookAudioSettings {
            preferences: state.book_audio.get(id).cloned().unwrap_or_default(),
            guide_seen: state.audio_guide_seen,
        })
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_audio_settings(
    app: tauri::AppHandle,
    project_id: String,
    change: Option<BookAudioChange>,
) -> Result<BookAudioSettings, AppStateError> {
    tauri::async_runtime::spawn_blocking(move || {
        let changed = change.as_ref().map(|edit| match edit {
            BookAudioChange::DismissGuide => BookAudioChanged(None),
            _ => BookAudioChanged(Some(project_id.clone())),
        });
        let snapshot = app
            .state::<Arc<AppState>>()
            .book_audio(&project_id, change)?;
        if let Some(event) = changed {
            // Notifications invalidate a read; receivers always fetch the committed snapshot.
            let _ = event.emit(&app);
        }
        Ok(snapshot)
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn book_preferences_cannot_override_the_project_narrator() {
        let old: BookAudioPreferences =
            serde_json::from_str(r#"{"mode":"narrator","voice":{"kind":"library","id":"old"}}"#)
                .unwrap();
        let saved = serde_json::to_value(old).unwrap();
        assert_eq!(saved["mode"], "narrator");
        assert!(saved.get("voice").is_none());
        assert!(
            serde_json::from_str::<BookAudioChange>(
                r#"{"kind":"voice","value":{"kind":"library","id":"old"}}"#
            )
            .is_err()
        );
    }

    #[test]
    fn automatic_style_defaults_on_and_is_local_to_one_book() {
        let legacy: BookAudioPreferences = serde_json::from_str("{}").unwrap();
        assert!(legacy.auto_style);
        let disabled: BookAudioPreferences =
            serde_json::from_str(r#"{"autoStyle":false}"#).unwrap();
        assert!(!disabled.auto_style);
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        let app = AppState::open(path.clone());
        let edit = serde_json::from_str(r#"{"kind":"auto_style","value":false}"#).unwrap();
        app.book_audio("a", Some(edit)).unwrap();
        let reopened = AppState::open(path);
        let book = reopened.book_audio("a", None).unwrap();
        assert_eq!(
            serde_json::to_value(book).unwrap()["preferences"]["autoStyle"],
            false
        );
        assert!(
            reopened
                .book_audio("b", None)
                .unwrap()
                .preferences
                .auto_style
        );
    }

    #[test]
    fn hint_write_retries_failed_startup_read_and_preserves_other_books() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        std::fs::create_dir(&path).unwrap();
        let app = AppState::open(path.clone());
        assert!(matches!(
            app.book_audio("new", None),
            Err(AppStateError::Unavailable)
        ));
        assert!(matches!(
            app.book_audio("new", Some(BookAudioChange::DismissGuide)),
            Err(AppStateError::Unavailable)
        ));
        assert_eq!(app.forget_book("deleted"), Err(AppStateError::Unavailable));

        let bookmark = serde_json::json!({
            "projectId":"other", "chapterId":"c", "chapterTitle":"Chapter",
            "runId":"r", "unitIndex":2, "offsetMs":42
        });
        let initial = serde_json::json!({
            "version":1, "onboardingCompleted":true, "bookmark":bookmark,
            "trackGuideSeen":true, "bookAudio":{"other":{"mode":"multi_role"}}
        });
        std::fs::remove_dir(&path).unwrap();
        crate::atomic_json::save(&path, &initial, None).unwrap();
        app.book_audio("new", Some(BookAudioChange::DismissGuide))
            .unwrap();
        assert!(matches!(
            app.book_audio("deleted", None),
            Err(AppStateError::Unavailable)
        ));

        let reopened = AppState::open(path);
        let other = reopened.book_audio("other", None).unwrap();
        assert!(other.guide_seen);
        assert_eq!(other.preferences.mode, Some(ChapterAudioMode::MultiRole));
        let snapshot = reopened.snapshot().unwrap();
        assert!(snapshot.onboarding_completed);
        assert_eq!(serde_json::to_value(snapshot.bookmark).unwrap(), bookmark);
    }

    #[test]
    fn preferences_follow_the_book_and_the_guide_follows_the_app() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        let app = AppState::open(path.clone());
        assert!(!app.book_audio("a", None).unwrap().guide_seen);
        app.book_audio(
            "a",
            Some(BookAudioChange::Mode(ChapterAudioMode::MultiRole)),
        )
        .unwrap();
        let restored = AppState::open(path);
        assert_eq!(
            restored.book_audio("a", None).unwrap().preferences.mode,
            Some(ChapterAudioMode::MultiRole)
        );
        let other = restored.book_audio("b", None).unwrap();
        assert!(!other.guide_seen && other.preferences.mode.is_none());
        restored
            .book_audio("a", Some(BookAudioChange::DismissGuide))
            .unwrap();
        assert!(restored.book_audio("b", None).unwrap().guide_seen);
        restored.forget_book("a").unwrap();
        assert!(
            AppState::open(restored.path)
                .book_audio("a", None)
                .unwrap()
                .preferences
                .mode
                .is_none()
        );
    }

    #[test]
    fn mode_configured_defaults_false_for_new_books_and_true_for_legacy_records() {
        let legacy: BookAudioPreferences = serde_json::from_str(r#"{"mode":"narrator"}"#).unwrap();
        assert!(legacy.mode_configured);
        assert!(!BookAudioPreferences::default().mode_configured);

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("state.json");
        let app = AppState::open(path.clone());
        assert!(
            !app.book_audio("book-a", None)
                .unwrap()
                .preferences
                .mode_configured
        );

        app.book_audio("book-a", Some(BookAudioChange::ConfirmMode))
            .unwrap();
        app.book_audio(
            "book-b",
            Some(BookAudioChange::Mode(ChapterAudioMode::MultiRole)),
        )
        .unwrap();

        let reopened = AppState::open(path);
        assert!(
            reopened
                .book_audio("book-a", None)
                .unwrap()
                .preferences
                .mode_configured
        );
        assert!(
            reopened
                .book_audio("book-b", None)
                .unwrap()
                .preferences
                .mode_configured
        );
        assert!(
            !reopened
                .book_audio("book-c", None)
                .unwrap()
                .preferences
                .mode_configured
        );
    }
}
