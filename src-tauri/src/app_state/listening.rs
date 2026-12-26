//! Per-book listening progress is independent of recording availability and generation.
mod playable;

use super::{AppState, AppStateError, ListeningBookmark, StoredState};
use crate::{
    chapter_audio::{ChapterAudioMode, ChapterAudioState},
    database::entity::{chapter, project},
};
use sea_orm::{ColumnTrait, DatabaseConnection, EntityTrait, QueryFilter};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::Manager;

const MAX_AHEAD: u32 = 20;

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningEntry {
    pub chapter_id: String,
    pub finished: bool,
    pub bookmark: Option<ListeningBookmark>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BookListening {
    ahead: u32,
    history: Vec<ListeningEntry>,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningLibrary {
    ahead: u32,
    playable: Vec<String>,
    history: Vec<ListeningEntry>,
}

#[derive(Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum ListeningChange {
    Ahead { count: u32 },
    Finish { chapter_id: String },
    Reset { chapter_id: String },
}

impl BookListening {
    fn record(&mut self, bookmark: ListeningBookmark) {
        // Most writes only move the playhead within the current chapter.
        if let Some(current) = self.history.first_mut()
            && current.chapter_id == bookmark.chapter_id
        {
            current.bookmark = Some(bookmark);
            current.finished = false;
            return;
        }
        self.history
            .retain(|entry| entry.chapter_id != bookmark.chapter_id);
        self.history.insert(
            0,
            ListeningEntry {
                chapter_id: bookmark.chapter_id.clone(),
                finished: false,
                bookmark: Some(bookmark),
            },
        );
    }

    // Marking a chapter manually must not displace a real playback position.
    fn finish(&mut self, chapter_id: String) {
        if let Some(entry) = self
            .history
            .iter_mut()
            .find(|entry| entry.chapter_id == chapter_id)
        {
            entry.finished = true;
        } else {
            let first_manual = self
                .history
                .partition_point(|entry| entry.bookmark.is_some());
            self.history.insert(
                first_manual,
                ListeningEntry {
                    chapter_id,
                    finished: true,
                    bookmark: None,
                },
            );
        }
    }
}

impl StoredState {
    // Older v1 files have either one global bookmark or one per book.
    pub(super) fn restore_listening(&mut self) {
        if let Some(mark) = &self.bookmark {
            self.bookmarks
                .entry(mark.project_id.clone())
                .or_insert_with(|| mark.clone());
        }
        for (id, mark) in &self.bookmarks {
            if id == &mark.project_id && !self.listening.contains_key(id) {
                self.listening
                    .entry(id.clone())
                    .or_default()
                    .record(mark.clone());
            }
        }
    }

    fn reset_chapter(&mut self, id: &str, chapter_id: &str) {
        let Some(book) = self.listening.get_mut(id) else {
            return;
        };
        book.history.retain(|entry| entry.chapter_id != chapter_id);
        if self
            .bookmarks
            .get(id)
            .is_some_and(|mark| mark.chapter_id == chapter_id)
        {
            self.bookmarks.remove(id);
            if let Some(previous) = book
                .history
                .iter()
                .find_map(|entry| entry.bookmark.as_ref())
            {
                self.bookmarks.insert(id.to_owned(), previous.clone());
            }
        }
        if self
            .bookmark
            .as_ref()
            .is_some_and(|mark| mark.project_id == id && mark.chapter_id == chapter_id)
        {
            self.bookmark = self.bookmarks.get(id).cloned();
        }
    }
}

impl AppState {
    fn read_listening<T: Default>(
        &self,
        id: &str,
        read: impl FnOnce(&BookListening) -> T,
    ) -> Result<T, AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        if inner.deleted_books.contains(id) {
            return Err(AppStateError::Unavailable);
        }
        let state = inner.load(&self.path)?;
        Ok(state.listening.get(id).map(read).unwrap_or_default())
    }

    fn listening(&self, id: &str) -> Result<BookListening, AppStateError> {
        self.read_listening(id, Clone::clone)
    }

    fn ahead(&self, id: &str) -> Result<u32, AppStateError> {
        self.read_listening(id, |book| book.ahead.min(MAX_AHEAD))
    }

    fn update_listening(
        &self,
        id: &str,
        update: impl FnOnce(&mut StoredState),
    ) -> Result<(), AppStateError> {
        let mut inner = self.inner.lock().map_err(|_| AppStateError::Unavailable)?;
        if inner.deleted_books.contains(id) {
            // A queued position flush may arrive after book deletion.
            return Ok(());
        }
        let state = inner.load(&self.path)?;
        let mut next = state.clone();
        update(&mut next);
        crate::atomic_json::save(&self.path, &next, None)
            .map_err(|_| AppStateError::WriteFailed)?;
        *state = next;
        Ok(())
    }

    pub(super) fn save_bookmark(&self, bookmark: ListeningBookmark) -> Result<(), AppStateError> {
        let id = bookmark.project_id.clone();
        self.update_listening(&id, |next| {
            next.listening
                .entry(id.clone())
                .or_default()
                .record(bookmark.clone());
            next.bookmarks.insert(id.clone(), bookmark.clone());
            next.bookmark = Some(bookmark);
            next.onboarding_completed = true;
        })
    }

    fn change_listening(&self, id: &str, change: ListeningChange) -> Result<(), AppStateError> {
        if matches!(change, ListeningChange::Ahead { count } if count > MAX_AHEAD) {
            return Err(AppStateError::InvalidChange);
        }
        self.update_listening(id, |next| match change {
            ListeningChange::Ahead { count } => {
                next.listening.entry(id.to_owned()).or_default().ahead = count;
            }
            ListeningChange::Finish { chapter_id } => {
                next.listening
                    .entry(id.to_owned())
                    .or_default()
                    .finish(chapter_id);
            }
            ListeningChange::Reset { chapter_id } => next.reset_chapter(id, &chapter_id),
        })
    }
}

/// Most recent playback first. Manual marks without a position follow real bookmarks.
pub(crate) fn history(
    app: &tauri::AppHandle,
    project_id: &str,
) -> Result<Vec<ListeningEntry>, AppStateError> {
    Ok(app.state::<Arc<AppState>>().listening(project_id)?.history)
}

/// Playback can check the window without copying history or inspecting any recordings.
#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_ahead(
    state: tauri::State<'_, Arc<AppState>>,
    project_id: String,
) -> Result<u32, AppStateError> {
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || state.ahead(&project_id))
        .await
        .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_library(
    app: tauri::AppHandle,
    project_id: String,
    mode: ChapterAudioMode,
) -> Result<ListeningLibrary, AppStateError> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = app.state::<DatabaseConnection>();
        let audio = app.state::<ChapterAudioState>();
        let playable = tauri::async_runtime::block_on(playable::chapters(
            db.inner(),
            &audio,
            &project_id,
            mode,
        ))?;
        let book = app.state::<Arc<AppState>>().listening(&project_id)?;
        Ok(ListeningLibrary {
            ahead: book.ahead.min(MAX_AHEAD),
            playable,
            history: book.history,
        })
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_change(
    app: tauri::AppHandle,
    project_id: String,
    change: ListeningChange,
) -> Result<(), AppStateError> {
    let db = app.state::<DatabaseConnection>();
    let exists = match &change {
        ListeningChange::Ahead { .. } => project::Entity::find_by_id(&project_id)
            .one(db.inner())
            .await
            .map(|project| project.is_some()),
        ListeningChange::Finish { chapter_id } | ListeningChange::Reset { chapter_id } => {
            chapter::Entity::find_by_id(chapter_id)
                .filter(chapter::Column::ProjectId.eq(&project_id))
                .one(db.inner())
                .await
                .map(|chapter| chapter.is_some())
        }
    };
    if !exists.map_err(|_| AppStateError::Unavailable)? {
        return Err(AppStateError::InvalidChange);
    }
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<Arc<AppState>>()
            .change_listening(&project_id, change)
    })
    .await
    .map_err(|_| AppStateError::Unavailable)?
}

#[cfg(test)]
mod tests;
