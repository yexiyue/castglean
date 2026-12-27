//! Only the current producer may replace a running plan. An edit is acknowledged
//! after its complete snapshot commits, independently of any playback intent.
use super::{
    ActiveBatch, BatchRequest, BatchStatus, BatchTarget, ChapterAudioMode, ChapterStage, Error,
    Item, ListeningBatch, Record, freeze_range,
};
use sea_orm::{DatabaseConnection, TransactionTrait};
use std::collections::HashMap;
use tokio::sync::oneshot;

#[derive(serde::Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum BatchEdit {
    Append { chapter_id: String, count: u32 },
    Next { chapter_id: String, count: u32 },
    Now { chapter_id: String, count: u32 },
    Remove { chapter_id: String },
    Skip { chapter_id: String },
    Retry { chapter_id: String },
    Clear,
    RetryFailed,
}

pub(super) struct Pending {
    pub edit: BatchEdit,
    pub reply: oneshot::Sender<Result<ListeningBatch, Error>>,
}

impl ActiveBatch {
    pub(super) fn submit(
        &self,
        project: &str,
        batch: &str,
        edit: BatchEdit,
    ) -> Result<oneshot::Receiver<Result<ListeningBatch, Error>>, Error> {
        if !self.matches(project, batch) || self.token.is_cancelled() {
            return Err(Error::Busy);
        }
        let (reply, receipt) = oneshot::channel();
        self.edits
            .try_send(Pending { edit, reply })
            .map_err(|_| Error::Busy)?;
        Ok(receipt)
    }
}

impl Item {
    pub(super) fn requeue(&mut self) {
        self.chapter.stage = ChapterStage::Queued;
        self.chapter.error = None;
        // A failed run isn't a playback target. A displaced *running* chapter
        // uses yield_current instead, retaining its readable prefix.
        self.chapter.run_id = None;
    }
}

impl Record {
    fn original_request(&self) -> Option<(&str, Option<BatchTarget>)> {
        if let Some((first, target)) = &self.initial {
            return Some((first, *target));
        }
        let first = &self.items.first()?.source.chapter_id;
        let count = self.items.len() as u32;
        // Older v2 records could not distinguish the two playback requests.
        let ambiguous = self.mode == ChapterAudioMode::MultiRole && count == 1;
        Some((
            first,
            (!ambiguous).then_some(BatchTarget::BookRange { count }),
        ))
    }

    pub(super) fn preserve_initial(&mut self) {
        if self.initial.is_none() {
            self.initial = self
                .original_request()
                .map(|(id, target)| (id.to_owned(), target));
        }
    }

    pub(super) fn matches_request(&self, request: &BatchRequest) -> bool {
        self.original_request().is_some_and(|(first, target)| {
            first == request.first_chapter_id
                && match target {
                    Some(original) => original == request.target,
                    None => request.target.requests_playback() && request.target.count() == 1,
                }
        })
    }

    pub(super) fn pending(&self) -> Option<usize> {
        self.items.iter().position(|i| i.chapter.stage.pending())
    }

    pub(super) fn position(&self, id: &str) -> Option<usize> {
        self.items.iter().position(|i| i.source.chapter_id == id)
    }

    pub(super) fn continuing(&self, previous: &Record, current: Option<usize>) -> Option<usize> {
        let id = &previous.items.get(current?)?.source.chapter_id;
        self.pending()
            .filter(|&i| self.items[i].source.chapter_id == *id)
    }

    fn yield_current(&mut self, previous: &Record, current: Option<usize>) {
        if let Some(index) = current
            && let Some(old) = self.position(&previous.items[index].source.chapter_id)
            && self.pending() != Some(old)
        {
            // The player may still be consuming this run while the new chapter
            // is prepared. Audio admission rechecks compatibility on resumption.
            self.items[old].chapter.stage = ChapterStage::Queued;
        }
    }

    fn schedule(
        &mut self,
        range: Vec<Item>,
        edit: &BatchEdit,
        current: Option<usize>,
    ) -> Result<(), Error> {
        let existing: HashMap<_, _> = self
            .items
            .iter()
            .enumerate()
            .map(|(index, item)| (item.source.chapter_id.as_str(), index))
            .collect();
        let append = matches!(edit, BatchEdit::Append { .. });
        let next = matches!(edit, BatchEdit::Next { .. });
        let mut moved = vec![false; self.items.len()];
        let mut ordered = Vec::with_capacity(range.len());
        for item in range {
            if let Some(&index) = existing.get(item.source.chapter_id.as_str()) {
                let old = &self.items[index];
                if old.source != item.source {
                    return Err(Error::Conflict);
                }
                if append || (next && current == Some(index)) {
                    continue;
                }
                moved[index] = true;
                let mut selected = old.clone();
                if matches!(edit, BatchEdit::Now { .. })
                    && selected.chapter.stage == ChapterStage::Failed
                {
                    selected.requeue();
                }
                ordered.push(selected);
            } else {
                ordered.push(item);
            }
        }
        if append {
            self.items.extend(ordered);
            return Ok(());
        }
        let anchor = match current {
            Some(index) => index + usize::from(next),
            None => self.pending().unwrap_or(self.items.len()),
        };
        let insert = moved[..anchor].iter().filter(|&&m| !m).count();
        let mut flags = moved.into_iter();
        self.items.retain(|_| flags.next() == Some(false));
        self.items.splice(insert..insert, ordered);
        Ok(())
    }

    fn change(&mut self, edit: &BatchEdit, current: Option<usize>) -> Result<(), Error> {
        match edit {
            BatchEdit::Remove { chapter_id } | BatchEdit::Skip { chapter_id } => {
                let index = self.position(chapter_id).ok_or(Error::NotFound)?;
                let is_current = current == Some(index);
                if self.items[index].chapter.stage.ready()
                    || is_current != matches!(edit, BatchEdit::Skip { .. })
                {
                    return Err(Error::Conflict);
                }
                self.items.remove(index);
            }
            BatchEdit::Clear => self.items.retain(|item| item.chapter.stage.ready()),
            BatchEdit::Retry { chapter_id } => {
                let index = self.position(chapter_id).ok_or(Error::NotFound)?;
                if self.items[index].chapter.stage != ChapterStage::Failed {
                    return Err(Error::Conflict);
                }
                self.items[index].requeue();
            }
            BatchEdit::RetryFailed => {
                if !self
                    .items
                    .iter()
                    .any(|i| i.chapter.stage == ChapterStage::Failed)
                {
                    return Err(Error::Conflict);
                }
                for item in &mut self.items {
                    if item.chapter.stage == ChapterStage::Failed {
                        item.requeue();
                    }
                }
            }
            _ => return Err(Error::InvalidData),
        }
        // The first non-terminal row is the producer's current chapter. Retrying an
        // earlier failure must not make the running chapter look removable.
        if let Some(index) = current
            && matches!(edit, BatchEdit::Retry { .. } | BatchEdit::RetryFailed)
        {
            let retries = self
                .items
                .extract_if(..index, |item| item.chapter.stage.pending())
                .collect::<Vec<_>>();
            let after = index + 1 - retries.len();
            self.items.splice(after..after, retries);
        }
        Ok(())
    }
}

pub(super) async fn commit(
    db: &DatabaseConnection,
    previous: &Record,
    edit: BatchEdit,
    current: Option<usize>,
) -> Result<(Record, ListeningBatch), Error> {
    let tx = db.begin().await.map_err(|_| Error::WriteFailed)?;
    crate::project::store::lock(&tx, &previous.project)
        .await
        .map_err(|_| Error::NotFound)?;
    let mut record = previous.clone();
    record.preserve_initial();
    match &edit {
        BatchEdit::Append { chapter_id, count }
        | BatchEdit::Next { chapter_id, count }
        | BatchEdit::Now { chapter_id, count } => {
            let items = freeze_range(&tx, &record.project, chapter_id, *count).await?;
            record.schedule(items, &edit, current)?;
        }
        _ => record.change(&edit, current)?,
    }
    if matches!(edit, BatchEdit::Now { .. }) {
        record.yield_current(previous, current);
    }
    if previous.status != BatchStatus::Running {
        if record.pending().is_none() {
            record.status = BatchStatus::Finished;
        } else if previous.status == BatchStatus::Finished
            || matches!(
                edit,
                BatchEdit::Now { .. } | BatchEdit::Retry { .. } | BatchEdit::RetryFailed
            )
        {
            // Restarting a finished queue is a new submission, unlike resuming an interrupted one.
            if previous.status == BatchStatus::Finished {
                record.capture_narrator(&tx).await?;
            }
            for item in &mut record.items {
                if item.chapter.stage.pending() {
                    item.requeue();
                }
            }
            record.status = BatchStatus::Running;
        }
    }
    let view = record.view(&tx).await.map_err(|_| Error::ReadFailed)?;
    record.save(&tx).await.map_err(|_| Error::WriteFailed)?;
    tx.commit().await.map_err(|_| Error::WriteFailed)?;
    Ok((record, view))
}

#[cfg(test)]
#[path = "edit_test.rs"]
mod tests;
