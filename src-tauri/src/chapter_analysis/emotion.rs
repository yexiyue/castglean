//! Manual classifications have a lifecycle independent of attribution and synthesis.
mod classifier;
mod plan;
mod storage;
#[cfg(test)]
mod tests;

use super::{query, store, types::*, validation};
use crate::engine::EngineState;
use classifier::{EmotionLabels, classify};
use sea_orm::DatabaseConnection;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

const LIMIT: usize = 4096;

#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct EmotionTarget {
    source: SourceBinding,
    revision: u32,
    scope: EmotionScope,
}

#[derive(Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum EmotionScope {
    Chapter,
    Passage { range: ByteRange },
    Selection { range: ByteRange },
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum EmotionError {
    Empty,
    ModelUnavailable,
    Changed,
    TooLarge,
    SelectionLimit,
    Cancelled,
    Failed,
}

impl From<sea_orm::DbErr> for EmotionError {
    fn from(_: sea_orm::DbErr) -> Self {
        Self::Failed
    }
}

impl From<AnalysisError> for EmotionError {
    fn from(error: AnalysisError) -> Self {
        match error {
            AnalysisError::Conflict | AnalysisError::SourceChanged | AnalysisError::NotFound => {
                Self::Changed
            }
            _ => Self::Failed,
        }
    }
}

#[derive(Serialize, specta::Type)]
pub(crate) struct EmotionProgress {
    completed: u32,
    total: u32,
}

#[derive(Debug, Serialize, specta::Type)]
pub(crate) struct PassageEmotion {
    line: u32,
    range: ByteRange,
    selection: bool,
    labels: EmotionLabels,
}

#[derive(Debug, Default, Serialize, specta::Type)]
pub(crate) struct ChapterEmotions {
    rows: Vec<PassageEmotion>,
    complete: bool,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    range: ByteRange,
    selection: bool,
    labels: EmotionLabels,
}

fn check_cancelled(token: &CancellationToken) -> Result<(), EmotionError> {
    if token.is_cancelled() {
        Err(EmotionError::Cancelled)
    } else {
        Ok(())
    }
}

struct Prepared {
    version: Option<String>,
    text: String,
    results: plan::Results,
}

impl EmotionTarget {
    async fn prepare(
        &self,
        db: &DatabaseConnection,
        root: &Path,
        entries: Vec<Entry>,
    ) -> Result<Prepared, EmotionError> {
        let version = self.current(db).await?;
        let text = query::read_text(root, &self.source)?;
        let results = self.restore(db, &text, version.as_deref(), entries).await?;
        if self.current(db).await? != version {
            return Err(EmotionError::Changed);
        }
        Ok(Prepared {
            version,
            text,
            results,
        })
    }
}

pub(super) async fn read(
    db: &DatabaseConnection,
    root: &Path,
    source: SourceBinding,
    revision: u32,
) -> Result<ChapterEmotions, EmotionError> {
    let target = EmotionTarget {
        source,
        revision,
        scope: EmotionScope::Chapter,
    };
    let entries = storage::load(db, &target.source).await?;
    if entries.is_empty() {
        target.current(db).await?;
        return Ok(ChapterEmotions::default());
    }
    let prepared = target.prepare(db, root, entries).await?;
    Ok(prepared.results.project(&prepared.text))
}

/// Source verification and model discovery run on the blocking pool. No database
/// connection is held while the classifier is running.
pub(super) async fn analyze(
    db: &DatabaseConnection,
    root: &Path,
    engine: &EngineState,
    target: EmotionTarget,
    refresh: bool,
    token: &CancellationToken,
    mut progress: impl FnMut(EmotionProgress) -> bool,
) -> Result<ChapterEmotions, EmotionError> {
    check_cancelled(token)?;
    let entries = storage::load(db, &target.source).await?;
    let Prepared {
        version,
        text,
        mut results,
    } = target.prepare(db, root, entries).await?;
    let work = results.pending(&target, &text, refresh)?;
    check_cancelled(token)?;
    if !work.is_empty() {
        let session = engine
            .analysis_session()
            .ok_or(EmotionError::ModelUnavailable)?;
        let mut last = Instant::now();
        for (i, range) in work.iter().enumerate() {
            check_cancelled(token)?;
            if i == 0 || last.elapsed() >= Duration::from_millis(150) {
                if !progress(EmotionProgress {
                    completed: i as u32,
                    total: work.len() as u32,
                }) {
                    return Err(EmotionError::Cancelled);
                }
                last = Instant::now();
            }
            let labels = classify(&session, &text, target.source.start, range, token).await?;
            results.put(range.clone(), labels, &target.scope);
        }
    }
    if results.changed {
        storage::save(db, &target, version, results.entries(), token).await?;
    }
    Ok(results.project(&text))
}
