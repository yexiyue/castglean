//! Book-wide listening defaults. Generation requests still freeze their own input.
use super::{AppState, AppStateError};
use crate::{
    chapter_audio::{ChapterAudioDeviceChoice, ChapterAudioMode},
    voice_binding::VoiceRef,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Default, Serialize, Deserialize, specta::Type)]
pub(crate) struct BookAudioPreferences {
    mode: Option<ChapterAudioMode>,
    device: Option<ChapterAudioDeviceChoice>,
    voice: Option<VoiceRef>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookAudioSettings {
    preferences: BookAudioPreferences,
    guide_seen: bool,
    track_guide_seen: bool,
}

#[derive(Deserialize, specta::Type)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub(crate) enum BookAudioChange {
    Mode(ChapterAudioMode),
    Device(ChapterAudioDeviceChoice),
    Voice(VoiceRef),
    DismissGuide,
    DismissTrackGuide,
}

impl AppState {
    fn book_audio(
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
            if matches!(change, BookAudioChange::DismissTrackGuide) {
                next.track_guide_seen = true;
            } else {
                next.audio_guide_seen = true;
            }
            match change {
                BookAudioChange::Mode(mode) => {
                    next.book_audio.entry(id.to_owned()).or_default().mode = Some(mode)
                }
                BookAudioChange::Device(device) => {
                    next.book_audio.entry(id.to_owned()).or_default().device = Some(device)
                }
                BookAudioChange::Voice(voice) => {
                    next.book_audio.entry(id.to_owned()).or_default().voice = Some(voice)
                }
                BookAudioChange::DismissGuide | BookAudioChange::DismissTrackGuide => {}
            }
            crate::atomic_json::save(&self.path, &next, None)
                .map_err(|_| AppStateError::WriteFailed)?;
            *state = next;
        }
        Ok(BookAudioSettings {
            preferences: state.book_audio.get(id).cloned().unwrap_or_default(),
            guide_seen: state.audio_guide_seen,
            track_guide_seen: state.track_guide_seen,
        })
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn book_audio_settings(
    state: tauri::State<'_, Arc<AppState>>,
    project_id: String,
    change: Option<BookAudioChange>,
) -> Result<BookAudioSettings, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.book_audio(&project_id, change))
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[cfg(test)]
mod tests {
    use super::*;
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
            "bookAudio":{"other":{"mode":"multi_role"}}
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
        let after_track = app
            .book_audio("a", Some(BookAudioChange::DismissTrackGuide))
            .unwrap();
        assert!(after_track.track_guide_seen && !after_track.guide_seen);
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
        assert!(other.guide_seen && other.track_guide_seen && other.preferences.mode.is_none());
        restored.forget_book("a").unwrap();
        assert!(
            AppState::open(restored.path.clone())
                .book_audio("a", None)
                .unwrap()
                .preferences
                .mode
                .is_none()
        );
    }
}
