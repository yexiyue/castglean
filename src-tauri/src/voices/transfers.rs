//! 受控文件会话与有界后台任务。文件处理复用宿主 runtime，不占用引擎 LocalSet。
use super::*;
use std::{collections::HashMap, path::PathBuf};
use talechime::{ImportPreview, TransferControl, TransferLimits};
use tauri::Manager;

#[derive(Default)]
pub(super) struct Transfers {
    next: u32,
    selections: HashMap<u32, Vec<PathBuf>>,
    previews: HashMap<u32, PreviewSlot>,
    tasks: HashMap<u32, TaskSlot>,
}
struct InspectedImport {
    preview: ImportPreview,
    packages: official::VerifiedPackages,
}

struct PreviewSlot {
    ready: Option<InspectedImport>,
    submitted: Option<(Vec<VoiceImportDecision>, u32)>,
    filenames: Vec<String>,
}
struct TaskSlot {
    snapshot: VoiceTaskSnapshot,
    control: Option<TransferControl>,
    export_path: Option<PathBuf>,
    filenames: Vec<String>,
}
impl Transfers {
    fn id(&mut self) -> Result<u32, VoiceError> {
        self.next = self
            .next
            .checked_add(1)
            .ok_or_else(|| VoiceError::new(VoiceFailure::LimitExceeded))?;
        Ok(self.next)
    }
    fn ensure_available(&self) -> Result<(), VoiceError> {
        if self.tasks.values().any(|t| t.control.is_some()) {
            return Err(VoiceError::new(VoiceFailure::Busy));
        }
        if self.tasks.len() >= 32 {
            return Err(VoiceError::new(VoiceFailure::LimitExceeded));
        }
        Ok(())
    }
    pub(super) fn select(&mut self, paths: Vec<PathBuf>) -> Result<VoiceFileSelection, VoiceError> {
        if paths.is_empty() || paths.len() > 32 || self.selections.len() >= 4 {
            return Err(VoiceError::new(VoiceFailure::LimitExceeded));
        }
        let id = self.id()?;
        let files = paths
            .iter()
            .enumerate()
            .map(|(index, p)| SelectedVoiceFile {
                index: index as u32,
                name: p
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
            })
            .collect();
        self.selections.insert(id, paths);
        Ok(VoiceFileSelection { id, files })
    }
    fn selected_paths(
        &self,
        selection: u32,
        indices: Vec<u32>,
    ) -> Result<Vec<PathBuf>, VoiceError> {
        let files = self
            .selections
            .get(&selection)
            .ok_or_else(|| VoiceError::new(VoiceFailure::StalePreview))?;
        let mut seen = std::collections::HashSet::new();
        let mut paths = Vec::new();
        for index in indices {
            if !seen.insert(index) {
                return Err(VoiceError::new(VoiceFailure::InvalidPackage));
            }
            paths.push(
                files
                    .get(index as usize)
                    .ok_or_else(|| VoiceError::new(VoiceFailure::InvalidPackage))?
                    .clone(),
            );
        }
        if paths.is_empty() {
            return Err(VoiceError::new(VoiceFailure::InvalidPackage));
        }
        Ok(paths)
    }
    fn submitted(
        &self,
        preview_id: u32,
        decisions: &[VoiceImportDecision],
    ) -> Result<Option<u32>, VoiceError> {
        let slot = self
            .previews
            .get(&preview_id)
            .ok_or_else(|| VoiceError::new(VoiceFailure::StalePreview))?;
        if let Some((original, id)) = &slot.submitted {
            return if original == decisions {
                Ok(Some(*id))
            } else {
                Err(VoiceError::new(VoiceFailure::Conflict))
            };
        }
        Ok(None)
    }
    fn validate_import_decisions(
        &self,
        preview_id: u32,
        decisions: &[VoiceImportDecision],
    ) -> Result<(), VoiceError> {
        let inspected = self
            .previews
            .get(&preview_id)
            .and_then(|slot| slot.ready.as_ref())
            .ok_or_else(|| VoiceError::new(VoiceFailure::StalePreview))?;
        if decisions.is_empty() {
            return Err(VoiceError::new(VoiceFailure::InvalidPackage));
        }
        let mut seen = std::collections::HashSet::new();
        for decision in decisions {
            let Some(entry) = inspected.preview.entries().get(decision.entry as usize) else {
                return Err(VoiceError::new(VoiceFailure::InvalidPackage));
            };
            if !seen.insert(decision.entry) {
                return Err(VoiceError::new(VoiceFailure::InvalidPackage));
            }
            if matches!(decision.action, VoiceImportAction::Import)
                && entry
                    .conflicts
                    .contains(&talechime::ImportConflict::IdentityConflict)
            {
                let mut error = VoiceError::new(VoiceFailure::Conflict);
                error.input_index = Some(decision.entry);
                return Err(error);
            }
            if matches!(
                decision.action,
                VoiceImportAction::Import | VoiceImportAction::ImportAsNew
            ) && entry
                .asset
                .description()
                .is_none_or(|text| text.trim().is_empty())
                && decision
                    .description
                    .as_deref()
                    .is_none_or(|text| text.trim().is_empty())
            {
                let mut error = VoiceError::new(VoiceFailure::MissingDescription);
                error.input_index = Some(decision.entry);
                return Err(error);
            }
        }
        Ok(())
    }
    fn begin(
        &mut self,
        kind: VoiceTaskKind,
        total: u32,
        filenames: Vec<String>,
        app: &tauri::AppHandle,
    ) -> Result<(u32, TransferControl), VoiceError> {
        self.ensure_available()?;
        let id = self.id()?;
        let handle = app.clone();
        let control = TransferControl::with_progress(move |p| {
            let state = handle.state::<VoiceState>();
            if let Ok(mut registry) = state.transfers.lock()
                && let Some(task) = registry.tasks.get_mut(&id)
            {
                task.snapshot.sequence = task.snapshot.sequence.saturating_add(1);
                task.snapshot.stage = match p.stage {
                    talechime::TransferStage::Checking => VoiceTaskStage::Checking,
                    talechime::TransferStage::Planning => VoiceTaskStage::Planning,
                    talechime::TransferStage::Writing => VoiceTaskStage::Writing,
                    talechime::TransferStage::Committing => VoiceTaskStage::Committing,
                    talechime::TransferStage::Completed => VoiceTaskStage::Completed,
                };
                task.snapshot.completed = p.completed as u32;
                task.snapshot.total = p.total as u32;
                task.snapshot.bytes = p.bytes as f64;
                let snapshot = task.snapshot.clone();
                drop(registry);
                VoiceTransferEvent::publish(snapshot, &handle);
            }
        });
        self.tasks.insert(
            id,
            TaskSlot {
                snapshot: VoiceTaskSnapshot {
                    id,
                    sequence: 0,
                    kind,
                    state: VoiceTaskState::Running,
                    stage: VoiceTaskStage::Checking,
                    completed: 0,
                    total,
                    bytes: 0.0,
                    preview: None,
                    items: Vec::new(),
                    error: None,
                    filename: None,
                },
                control: Some(control.clone()),
                export_path: None,
                filenames,
            },
        );
        Ok((id, control))
    }
    pub(super) fn occupied(&self) -> bool {
        !self.previews.is_empty()
            || self.tasks.values().any(|t| {
                matches!(
                    t.snapshot.state,
                    VoiceTaskState::Running | VoiceTaskState::Cancelling
                )
            })
    }
    pub(super) fn export_path(&self, id: u32) -> Result<PathBuf, VoiceError> {
        self.tasks
            .get(&id)
            .filter(|task| {
                matches!(task.snapshot.kind, VoiceTaskKind::Export)
                    && task.snapshot.state == VoiceTaskState::Completed
            })
            .and_then(|task| task.export_path.clone())
            .ok_or_else(|| VoiceError::new(VoiceFailure::Unavailable))
    }

    pub(super) fn snapshots(&self) -> Vec<VoiceTaskSnapshot> {
        let mut snapshots: Vec<_> = self.tasks.values().map(|t| t.snapshot.clone()).collect();
        snapshots.sort_by_key(|t| t.id);
        snapshots
    }
    pub(super) fn cancel(&mut self, id: u32) -> Result<VoiceTaskSnapshot, VoiceError> {
        let task = self
            .tasks
            .get_mut(&id)
            .ok_or_else(|| VoiceError::new(VoiceFailure::StalePreview))?;
        if let Some(control) = &task.control {
            control.cancel();
            task.snapshot.state = VoiceTaskState::Cancelling;
            task.snapshot.sequence = task.snapshot.sequence.saturating_add(1);
        }
        Ok(task.snapshot.clone())
    }
    pub(super) fn dismiss(&mut self, id: u32) -> Result<(), VoiceError> {
        if self.tasks.get(&id).is_some_and(|t| t.control.is_some()) {
            return Err(VoiceError::new(VoiceFailure::Busy));
        }
        self.tasks.remove(&id);
        self.previews.remove(&id);
        Ok(())
    }
    pub(super) fn release_selection(&mut self, id: u32) {
        self.selections.remove(&id);
    }
}
fn unavailable() -> VoiceError {
    VoiceError::new(VoiceFailure::Unavailable)
}
impl VoiceState {
    pub(super) fn select_files(
        &self,
        paths: Vec<PathBuf>,
    ) -> Result<VoiceFileSelection, VoiceError> {
        self.transfers
            .lock()
            .map_err(|_| unavailable())?
            .select(paths)
    }
    pub(super) fn start_inspect(
        &self,
        app: tauri::AppHandle,
        selection: u32,
        indices: Vec<u32>,
    ) -> Result<u32, VoiceError> {
        let mut registry = self.transfers.lock().map_err(|_| unavailable())?;
        if registry.previews.values().any(|p| p.ready.is_some()) {
            return Err(VoiceError::new(VoiceFailure::Busy));
        }
        let paths = registry.selected_paths(selection, indices)?;
        let filenames = paths
            .iter()
            .map(|path| {
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned()
            })
            .collect();
        let (id, control) =
            registry.begin(VoiceTaskKind::Inspect, paths.len() as u32, filenames, &app)?;
        drop(registry);
        let library = self.library.clone();
        run(app.clone(), id, move || {
            let preview = library.inspect_import(&paths, TransferLimits::default(), &control)?;
            let packages = official::VerifiedPackages::inspect(&app, &preview, &paths, &control)?;
            Ok(JobResult::Preview(InspectedImport { preview, packages }))
        });
        Ok(id)
    }
    pub(super) fn start_import(
        &self,
        app: tauri::AppHandle,
        preview_id: u32,
        decisions: Vec<VoiceImportDecision>,
    ) -> Result<u32, VoiceError> {
        let mut registry = self.transfers.lock().map_err(|_| unavailable())?;
        if let Some(id) = registry.submitted(preview_id, &decisions)? {
            return Ok(id);
        }
        registry.ensure_available()?;
        let filenames = registry
            .previews
            .get(&preview_id)
            .map(|p| p.filenames.clone())
            .unwrap_or_default();
        // Description is required at library entry: an import decision for an
        // entry whose package description is empty must carry a filled one.
        registry.validate_import_decisions(preview_id, &decisions)?;
        let (id, control) = registry.begin(
            VoiceTaskKind::Import,
            decisions.len() as u32,
            filenames,
            &app,
        )?;
        // Validation and task allocation must succeed before consuming the preview.
        let InspectedImport { preview, packages } = registry
            .previews
            .get_mut(&preview_id)
            .and_then(|slot| slot.ready.take())
            .ok_or_else(unavailable)?;
        if let Some(slot) = registry.previews.get_mut(&preview_id) {
            slot.submitted = Some((decisions.clone(), id));
        }
        let inspect_snapshot = registry.tasks.get_mut(&preview_id).map(|task| {
            task.snapshot.preview = None;
            task.snapshot.sequence = task.snapshot.sequence.saturating_add(1);
            task.snapshot.clone()
        });
        drop(registry);
        if let Some(snapshot) = inspect_snapshot {
            VoiceTransferEvent::publish(snapshot, &app);
        }
        let library = self.library.clone();
        run(app, id, move || {
            let fills: Vec<(usize, String)> = decisions
                .iter()
                .filter_map(|decision| {
                    let text = decision.description.as_deref()?;
                    let trimmed = text.trim();
                    (!trimmed.is_empty()).then(|| (decision.entry as usize, trimmed.to_owned()))
                })
                .collect();
            let decisions = decisions
                .into_iter()
                .map(|d| talechime::ImportDecision {
                    entry: d.entry as usize,
                    action: match d.action {
                        VoiceImportAction::Import => talechime::ImportAction::Import,
                        VoiceImportAction::ImportAsNew => talechime::ImportAction::ImportAsNew,
                        VoiceImportAction::Skip => talechime::ImportAction::Skip,
                    },
                })
                .collect();
            let plan = library
                .plan_import(preview, decisions)
                .map_err(VoiceError::from)?;
            let mut report = library.import_selected(plan, &control);
            for (entry, text) in fills {
                let Some(item) = report.items.iter_mut().find(|item| item.entry == entry) else {
                    continue;
                };
                let Some(local_id) = item.local_id.clone() else {
                    continue;
                };
                if let Err(error) = library.describe(&local_id, Some(&text)) {
                    item.status = talechime::ImportStatus::Failed;
                    item.error = Some(error);
                }
            }
            packages.publish(&mut report);
            Ok(JobResult::Import(report))
        });
        Ok(id)
    }
    pub(super) fn start_export(
        &self,
        app: tauri::AppHandle,
        ids: Vec<String>,
        path: PathBuf,
        replace: bool,
        library: talechime::VoiceLibrary,
    ) -> Result<u32, VoiceError> {
        let ids = ids
            .into_iter()
            .map(|id| id.parse())
            .collect::<Result<Vec<talechime::VoiceId>, _>>()
            .map_err(VoiceError::from)?;
        let (id, control) = self.transfers.lock().map_err(|_| unavailable())?.begin(
            VoiceTaskKind::Export,
            ids.len() as u32,
            Vec::new(),
            &app,
        )?;
        run(app, id, move || {
            let report = library
                .export_bundle(
                    &ids,
                    &path,
                    if replace {
                        talechime::ExportTarget::ReplaceConfirmed
                    } else {
                        talechime::ExportTarget::CreateNew
                    },
                    TransferLimits::default(),
                    &control,
                )
                .map_err(VoiceError::from)?;
            Ok(JobResult::Export {
                voices: report.voices as u32,
                bytes: report.bytes as f64,
                path,
            })
        });
        Ok(id)
    }
}
enum JobResult {
    Preview(InspectedImport),
    Import(talechime::ImportReport),
    Export {
        voices: u32,
        bytes: f64,
        path: PathBuf,
    },
}
fn run(
    app: tauri::AppHandle,
    id: u32,
    job: impl FnOnce() -> Result<JobResult, VoiceError> + Send + 'static,
) {
    tauri::async_runtime::spawn_blocking(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(job))
            .unwrap_or_else(|_| Err(unavailable()));
        let state = app.state::<VoiceState>();
        let Ok(mut registry) = state.transfers.lock() else {
            return;
        };
        let snapshot = registry.finish(id, result);
        drop(registry);
        if let Some(snapshot) = snapshot {
            if snapshot
                .error
                .iter()
                .chain(snapshot.items.iter().filter_map(|item| item.error.as_ref()))
                .any(|error| {
                    matches!(
                        error.code,
                        VoiceFailure::Io | VoiceFailure::Disk | VoiceFailure::Unavailable
                    )
                })
            {
                tracing::error!(name: "host.voice_transfer_failed", "voice transfer failed");
            }
            VoiceTransferEvent::publish(snapshot, &app);
        }
    });
}
impl Transfers {
    fn finish(
        &mut self,
        id: u32,
        result: Result<JobResult, VoiceError>,
    ) -> Option<VoiceTaskSnapshot> {
        let result = match result {
            Ok(JobResult::Preview(_))
                if self
                    .tasks
                    .get(&id)
                    .and_then(|t| t.control.as_ref())
                    .is_some_and(TransferControl::is_cancelled) =>
            {
                Err(VoiceError::new(VoiceFailure::Cancelled))
            }
            other => other,
        };
        if let Ok(JobResult::Preview(p)) = result {
            let preview = Some(super::library::preview(id, &p.preview, &p.packages));
            self.previews.insert(
                id,
                PreviewSlot {
                    ready: Some(p),
                    submitted: None,
                    filenames: self
                        .tasks
                        .get(&id)
                        .map(|task| task.filenames.clone())
                        .unwrap_or_default(),
                },
            );
            if let Some(task) = self.tasks.get_mut(&id) {
                task.snapshot.preview = preview;
                task.snapshot.state = VoiceTaskState::Completed;
            }
        } else if let Some(task) = self.tasks.get_mut(&id) {
            match result {
                Ok(JobResult::Import(report)) => {
                    let filenames = &task.filenames;
                    task.snapshot.items = report
                        .items
                        .into_iter()
                        .map(|item| VoiceItemResult {
                            name: item.name,
                            entry: item.entry as u32,
                            files: item
                                .sources
                                .iter()
                                .filter_map(|source| filenames.get(source.package_index).cloned())
                                .collect(),
                            local_id: item.local_id,
                            status: match item.status {
                                talechime::ImportStatus::Imported => VoiceItemStatus::Imported,
                                talechime::ImportStatus::AlreadyPresent => {
                                    VoiceItemStatus::AlreadyPresent
                                }
                                talechime::ImportStatus::Skipped => VoiceItemStatus::Skipped,
                                talechime::ImportStatus::Failed => VoiceItemStatus::Failed,
                                talechime::ImportStatus::Cancelled => VoiceItemStatus::Cancelled,
                                talechime::ImportStatus::NotAttempted => {
                                    VoiceItemStatus::NotAttempted
                                }
                            },
                            error: item.error.map(VoiceError::from),
                        })
                        .collect();
                    task.snapshot.state = if task
                        .snapshot
                        .items
                        .iter()
                        .any(|i| matches!(i.status, VoiceItemStatus::Failed))
                    {
                        VoiceTaskState::Failed
                    } else if task
                        .snapshot
                        .items
                        .iter()
                        .any(|i| matches!(i.status, VoiceItemStatus::Cancelled))
                    {
                        VoiceTaskState::Cancelled
                    } else {
                        VoiceTaskState::Completed
                    };
                }
                Ok(JobResult::Export {
                    voices,
                    bytes,
                    path,
                }) => {
                    task.snapshot.completed = voices;
                    task.snapshot.bytes = bytes;
                    task.snapshot.filename = path
                        .file_name()
                        .map(|name| name.to_string_lossy().into_owned());
                    task.export_path = Some(path);
                    task.snapshot.state = VoiceTaskState::Completed;
                }
                Err(error) => {
                    task.snapshot.state = if error.code == VoiceFailure::Cancelled {
                        VoiceTaskState::Cancelled
                    } else {
                        VoiceTaskState::Failed
                    };
                    task.snapshot.error = Some(error);
                }
                Ok(JobResult::Preview(_)) => {}
            }
        }
        let task = self.tasks.get_mut(&id)?;
        task.control = None;
        task.snapshot.sequence = task.snapshot.sequence.saturating_add(1);
        task.snapshot.stage = VoiceTaskStage::Completed;
        Some(task.snapshot.clone())
    }
}

#[cfg(test)]
#[path = "transfers_test.rs"]
mod tests;
