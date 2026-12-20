//! Retain only exact release packages for successful library imports.
use super::{Snapshot, download, snapshot};
use crate::voices::{OfficialTerms, VoiceError, VoiceFailure};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};
use talechime::{ImportPreview, ImportReport, ImportStatus, TransferControl};

#[derive(Default)]
pub(in crate::voices) struct VerifiedPackages(HashMap<usize, VerifiedPackage>);

struct VerifiedPackage {
    terms: OfficialTerms,
    staged: Option<(tempfile::NamedTempFile, PathBuf)>,
}

impl VerifiedPackages {
    pub(in crate::voices) fn inspect(
        app: &tauri::AppHandle,
        preview: &ImportPreview,
        paths: &[PathBuf],
        control: &TransferControl,
    ) -> Result<Self, VoiceError> {
        // A missing or incompatible catalog must not prevent personal imports.
        let Ok(catalog) = snapshot(app) else {
            return Ok(Self::default());
        };
        Self::check(
            &catalog,
            &crate::storage::data(app),
            preview,
            paths,
            control,
        )
    }

    pub(super) fn check(
        catalog: &Snapshot,
        data: &Path,
        preview: &ImportPreview,
        paths: &[PathBuf],
        control: &TransferControl,
    ) -> Result<Self, VoiceError> {
        let mut packages = HashMap::new();
        for entry in preview.entries() {
            let Some(voice) = catalog
                .voices
                .iter()
                .find(|v| v.matches_asset(&entry.asset))
            else {
                continue;
            };
            let file = &voice.files.package;
            // One SDK entry can originate from several packages. Only the original
            // single-voice release bytes can establish its official provenance.
            for source in &entry.sources {
                if control.is_cancelled() {
                    return Err(VoiceError::new(VoiceFailure::Cancelled));
                }
                let Some(path) = paths.get(source.package_index) else {
                    continue;
                };
                let Ok(Some(bytes)) = download::read(path, file) else {
                    continue;
                };
                let io = |_| VoiceError::new(VoiceFailure::Io);
                let destination = download::artifact(data, file).map_err(io)?;
                let staged = if *path == destination
                    || download::read(&destination, file).map_err(io)?.is_some()
                {
                    None
                } else {
                    Some((
                        download::stage(&destination, &bytes).map_err(io)?,
                        destination,
                    ))
                };
                packages.insert(
                    entry.index,
                    VerifiedPackage {
                        terms: voice.terms(),
                        staged,
                    },
                );
                break;
            }
        }
        Ok(Self(packages))
    }

    pub(in crate::voices) fn terms(&self, index: usize) -> Option<OfficialTerms> {
        self.0.get(&index).map(|package| package.terms.clone())
    }

    pub(in crate::voices) fn publish(mut self, report: &mut ImportReport) {
        for item in &mut report.items {
            if matches!(
                item.status,
                ImportStatus::Imported | ImportStatus::AlreadyPresent
            ) && item.local_id.is_some()
                && let Some((pending, destination)) =
                    self.0.remove(&item.entry).and_then(|p| p.staged)
                && let Err(error) = pending.persist(destination)
            {
                // The library item already exists. A retry can reuse it and repair the cache.
                item.status = ImportStatus::Failed;
                item.error = Some(error.error.into());
            }
        }
    }
}
