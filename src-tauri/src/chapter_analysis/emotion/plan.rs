//! Reconcile saved labels with the current chapter. Selection provenance is
//! independent of whether the selected bytes happen to match a whole passage.
use super::{
    ByteRange, ChapterEmotions, EmotionError, EmotionLabels, EmotionScope, EmotionTarget, Entry,
    LIMIT, PassageEmotion, SegmentKind, query, store, validation,
};
use crate::project::iter_line_ranges;
use sea_orm::ConnectionTrait;
use std::collections::{BTreeMap, BTreeSet};

impl EmotionTarget {
    pub(super) async fn current(
        &self,
        db: &impl ConnectionTrait,
    ) -> Result<Option<String>, EmotionError> {
        let source = &self.source;
        let binding = query::binding(db, &source.project_id, &source.chapter_id).await?;
        let state = store::state(db, &source.project_id, &source.chapter_id).await?;
        if binding != *source || state.as_ref().map_or(0, |s| s.revision as u32) != self.revision {
            return Err(EmotionError::Changed);
        }
        Ok(state.map(|s| s.current_version_id))
    }

    pub(super) async fn restore(
        &self,
        db: &impl ConnectionTrait,
        text: &str,
        version: Option<&str>,
        stored: Vec<Entry>,
    ) -> Result<Results, EmotionError> {
        let source = &self.source;
        if let Some(id) = version {
            let v = query::version(db, &source.project_id, id).await?;
            if v.dependencies.source == *source {
                validation::validate(&v, text, &query::characters(db, &source.project_id).await?)?;
                if v.segments.iter().any(|s| s.kind != SegmentKind::Unassigned) {
                    return Results::restore(
                        self,
                        text,
                        stored,
                        v.segments.into_iter().map(|s| s.range),
                    );
                }
            }
        }
        // A stale attribution still has a revision, but its offsets cannot define this chapter.
        let chapter = text
            .get(source.start as usize..source.end as usize)
            .ok_or(EmotionError::Changed)?;
        let lines = iter_line_ranges(chapter).map(|(start, end)| ByteRange {
            start: source.start + start,
            end: source.start + end,
        });
        Results::restore(self, text, stored, lines)
    }
}

pub(super) fn blank(text: &str) -> bool {
    text.chars()
        .all(|ch| ch.is_whitespace() || ch == '\u{feff}')
}

fn nonblank(text: &str, target: &EmotionTarget, range: &ByteRange) -> Result<bool, EmotionError> {
    if !validation::range_valid(text, &target.source, range) {
        return Err(EmotionError::Changed);
    }
    Ok(!blank(&text[range.start as usize..range.end as usize]))
}

pub(super) struct Results {
    entries: BTreeMap<ByteRange, Entry>,
    // Keep at most one excess gap to reject oversized jobs without indexing a whole book.
    partition: BTreeSet<ByteRange>,
    pub(super) changed: bool,
}

impl Results {
    fn restore(
        target: &EmotionTarget,
        text: &str,
        stored: Vec<Entry>,
        ranges: impl Iterator<Item = ByteRange>,
    ) -> Result<Self, EmotionError> {
        let mut entries = BTreeMap::new();
        for entry in stored {
            if !nonblank(text, target, &entry.range).unwrap_or(false) || !entry.labels.valid() {
                return Err(EmotionError::Failed);
            }
            if entries.insert(entry.range.clone(), entry).is_some() {
                return Err(EmotionError::Failed);
            }
        }
        let mut partition = BTreeSet::new();
        let mut missing = 0;
        for range in ranges {
            if !nonblank(text, target, &range)? {
                continue;
            }
            if !entries.contains_key(&range) {
                missing += 1;
                if missing > LIMIT + 1
                    && !matches!(&target.scope, EmotionScope::Passage { range: wanted } if wanted == &range)
                {
                    continue;
                }
            }
            partition.insert(range);
        }
        entries.retain(|range, entry| entry.selection || partition.contains(range));
        Ok(Self {
            entries,
            partition,
            changed: false,
        })
    }

    pub(super) fn pending(
        &mut self,
        target: &EmotionTarget,
        text: &str,
        refresh: bool,
    ) -> Result<Vec<ByteRange>, EmotionError> {
        let range = match &target.scope {
            EmotionScope::Chapter => {
                let work: Vec<_> = self
                    .partition
                    .iter()
                    .filter(|range| refresh || !self.entries.contains_key(*range))
                    .cloned()
                    .collect();
                if work.len() > LIMIT {
                    return Err(EmotionError::TooLarge);
                }
                return Ok(work);
            }
            EmotionScope::Passage { range } => {
                if !self.partition.contains(range) {
                    return Err(EmotionError::Changed);
                }
                range
            }
            EmotionScope::Selection { range } => {
                if !nonblank(text, target, range)? {
                    return Err(EmotionError::Empty);
                }
                if !self.entries.get(range).is_some_and(|e| e.selection) {
                    if self
                        .entries
                        .values()
                        .filter(|entry| entry.selection)
                        .count()
                        >= LIMIT
                    {
                        return Err(EmotionError::SelectionLimit);
                    }
                    // Promote an exact hit without loading the model or duplicating its labels.
                    if let Some(entry) = self.entries.get_mut(range) {
                        entry.selection = true;
                        self.changed = true;
                    }
                }
                range
            }
        };
        if !refresh && self.entries.contains_key(range) {
            return Ok(vec![]);
        }
        Ok(vec![range.clone()])
    }

    pub(super) fn put(&mut self, range: ByteRange, labels: EmotionLabels, scope: &EmotionScope) {
        let selection = matches!(scope, EmotionScope::Selection { .. })
            || self.entries.get(&range).is_some_and(|e| e.selection);
        self.entries.insert(
            range.clone(),
            Entry {
                range,
                selection,
                labels,
            },
        );
        self.changed = true;
    }

    pub(super) fn entries(&self) -> Vec<&Entry> {
        self.entries.values().collect()
    }

    pub(super) fn project(self, text: &str) -> ChapterEmotions {
        // Entries are in source order. Only advance to the last requested line.
        let mut lines = iter_line_ranges(text).peekable();
        let mut line = 0;
        let complete = !self.partition.is_empty()
            && self.partition.iter().all(|r| self.entries.contains_key(r));
        let rows = self
            .entries
            .into_values()
            .map(|entry| {
                while lines
                    .next_if(|(_, end)| *end <= entry.range.start)
                    .is_some()
                {
                    line += 1;
                }
                PassageEmotion {
                    line,
                    range: entry.range,
                    selection: entry.selection,
                    labels: entry.labels,
                }
            })
            .collect();
        ChapterEmotions { rows, complete }
    }
}
