//! Confirm a short-lived manifest of generated recordings. Preview is read-only.
mod catalog;
mod files;
#[cfg(test)]
mod tests;

use super::{ChapterAudioError as Error, ChapterAudioState, db, exporting_book};
use catalog::{History, Recording};
use files::{Inventory, Staged, Take};
use sea_orm::{DatabaseConnection, TransactionTrait};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::Manager;

#[derive(Clone, Copy, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ListeningStorageScope {
    Finished,
    Unused,
}
use ListeningStorageScope as Scope;

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningStoragePreview {
    preview_id: String,
    total_bytes: f64,
    selected_bytes: f64,
    versions: u32,
    chapters: Vec<ListeningStorageChapter>,
    unavailable: u32,
    busy: bool,
}

#[derive(Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ListeningStorageChapter {
    chapter_id: String,
    title: String,
}

struct Plan {
    id: String,
    project: String,
    created: Instant,
    scope: Scope,
    keep: u32,
    selected: HashMap<String, Take>,
}

// Bound retained manifests even if a dialog is abandoned or rapidly changed.
static PLANS: Mutex<VecDeque<Plan>> = Mutex::new(VecDeque::new());

impl Plan {
    fn issue(self) -> Result<(), Error> {
        let mut plans = PLANS.lock().map_err(|_| Error::WriteFailed)?;
        if plans.len() >= 4 {
            plans.pop_front();
        }
        plans.push_back(self);
        Ok(())
    }

    fn consume(project: &str, id: &str) -> Result<Self, Error> {
        let mut plans = PLANS.lock().map_err(|_| Error::ReadFailed)?;
        let index = plans
            .iter()
            .position(|p| p.id == id && p.project == project)
            .ok_or(Error::Conflict)?;
        plans
            .remove(index)
            .filter(|p| p.created.elapsed() < Duration::from_secs(600))
            .ok_or(Error::Conflict)
    }

    fn history(&self, app: &tauri::AppHandle, active: Option<String>) -> Result<History, Error> {
        let entries = crate::app_state::listening::history(app, &self.project)
            .map_err(|_| Error::ReadFailed)?;
        Ok(History::new(
            entries
                .into_iter()
                .map(|e| (e.chapter_id, e.finished, e.bookmark.map(|b| b.run_id))),
            self.keep,
            active,
        ))
    }

    fn preview(
        &mut self,
        state: &ChapterAudioState,
        rows: Vec<Recording>,
        history: &History,
        busy: bool,
    ) -> ListeningStoragePreview {
        let mut view = ListeningStoragePreview {
            preview_id: self.id.clone(),
            total_bytes: 0.,
            selected_bytes: 0.,
            versions: 0,
            chapters: vec![],
            unavailable: 0,
            busy,
        };
        let mut last = None;
        let mut inventory = Inventory::default();
        for row in rows {
            let Some((bytes, take)) = inventory.inspect(state, row) else {
                view.unavailable += 1;
                continue;
            };
            view.total_bytes += bytes as f64;
            let Some(take) = take else {
                view.unavailable += 1;
                continue;
            };
            if busy || !history.allows(&take.row, self.scope) {
                continue;
            }
            if last.as_ref() != Some(&take.row.chapter_id) {
                last = Some(take.row.chapter_id.clone());
                view.chapters.push(ListeningStorageChapter {
                    chapter_id: take.row.chapter_id.clone(),
                    title: take.row.title.clone().unwrap_or_default(),
                });
            }
            view.selected_bytes += bytes as f64;
            view.versions += 1;
            self.selected.insert(take.row.id.clone(), take);
        }
        view
    }

    async fn execute(
        mut self,
        db: &DatabaseConnection,
        state: &ChapterAudioState,
        read_history: impl Fn(&Self) -> Result<History, Error>,
    ) -> Result<u32, Error> {
        if self.selected.is_empty() {
            return Err(Error::Conflict);
        }
        let tx = db.begin().await.map_err(|_| Error::WriteFailed)?;
        crate::project::store::lock(&tx, &self.project)
            .await
            .map_err(|_| Error::Conflict)?;
        if catalog::busy(&tx, &self.project).await? {
            return Err(Error::Busy);
        }
        let rows = catalog::catalog(&tx, &self.project).await?;
        let history = read_history(&self)?;
        let mut selected = std::mem::take(&mut self.selected);
        let mut inventory = Inventory::default();
        let mut staged = Staged::default();
        let mut ids = vec![];
        for row in rows {
            let Some(take) = selected.remove(&row.id) else {
                continue;
            };
            if take.row != row || !history.allows(&row, self.scope) {
                return Err(Error::Conflict);
            }
            let id = row.id.clone();
            let current = inventory.inspect(state, row).and_then(|(_, t)| t);
            if current.as_ref() != Some(&take) {
                return Err(Error::Conflict);
            }
            staged.move_aside(take)?;
            ids.push(id);
        }
        // Playback progress lives outside the SQLite transaction. Check it again
        // after staging, before removing any records or unlinking WAVs.
        if !selected.is_empty() || history != read_history(&self)? {
            return Err(Error::Conflict);
        }
        super::batch::forget_recordings(&tx, &self.project, &ids)
            .await
            .map_err(|_| Error::WriteFailed)?;
        catalog::forget(&tx, &self.project, &ids).await?;
        tx.commit().await.map_err(|_| Error::WriteFailed)?;
        Ok(staged.finish())
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_storage_preview(
    app: tauri::AppHandle,
    project_id: String,
    scope: ListeningStorageScope,
    keep_recent: u32,
    active_run_id: Option<String>,
) -> Result<ListeningStoragePreview, Error> {
    let db = db(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ChapterAudioState>();
        let mut plan = Plan {
            id: uuid::Uuid::new_v4().to_string(),
            project: project_id,
            scope,
            keep: keep_recent,
            created: Instant::now(),
            selected: HashMap::new(),
        };
        let history = plan.history(&app, active_run_id)?;
        let busy = exporting_book(&app, &plan.project)
            || tauri::async_runtime::block_on(catalog::busy(&db, &plan.project))?;
        let rows = tauri::async_runtime::block_on(catalog::catalog(&db, &plan.project))?;
        let view = plan.preview(&state, rows, &history, busy);
        if !plan.selected.is_empty() {
            plan.issue()?;
        }
        Ok(view)
    })
    .await
    .map_err(|_| Error::ReadFailed)?
}

/// Returns the number of staged versions whose files could not be fully unlinked.
#[tauri::command]
#[specta::specta]
pub(crate) async fn listening_storage_clean(
    app: tauri::AppHandle,
    project_id: String,
    preview_id: String,
    active_run_id: Option<String>,
) -> Result<u32, Error> {
    let plan = Plan::consume(&project_id, &preview_id)?;
    let db = db(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ChapterAudioState>();
        let batches = app.state::<super::batch::Controller>();
        let _admission = batches.guard_cleanup(&project_id)?;
        let _guard = state.starting.blocking_lock();
        if exporting_book(&app, &project_id) {
            return Err(Error::Busy);
        }
        tauri::async_runtime::block_on(plan.execute(&db, &state, |plan| {
            plan.history(&app, active_run_id.clone())
        }))
    })
    .await
    .map_err(|_| Error::WriteFailed)?
}
