//! Own label validation, bounded model inputs and the union of thresholded predictions.
use super::{ByteRange, EmotionError, check_cancelled, plan};
use crate::engine::EmotionSession;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Default, Deserialize, Serialize, specta::Type, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct EmotionLabels {
    pub(super) emotions: Vec<String>,
    pub(super) tones: Vec<String>,
}

impl EmotionLabels {
    pub(super) fn valid(&self) -> bool {
        use castglean_emotion::{EMOTION_COUNT, LABELS};
        let (emotions, tones) = LABELS.split_at(EMOTION_COUNT);
        let valid = |labels: &[String], allowed: &[(&str, f32)]| {
            labels.len() <= allowed.len()
                && labels.iter().enumerate().all(|(i, label)| {
                    allowed.iter().any(|(name, _)| name == label) && !labels[..i].contains(label)
                })
        };
        valid(&self.emotions, emotions) && valid(&self.tones, tones)
    }
}

fn append_labels(labels: &mut Vec<String>, hits: impl Iterator<Item = (&'static str, f32)>) {
    for (label, _) in hits {
        if !labels.iter().any(|existing| existing == label) {
            labels.push(label.to_owned());
        }
    }
}

pub(super) async fn classify(
    session: &Arc<EmotionSession>,
    text: &str,
    chapter_start: u32,
    range: &ByteRange,
    token: &CancellationToken,
) -> Result<EmotionLabels, EmotionError> {
    const CHUNK_CHARS: usize = 120;
    let mut start = range.start as usize;
    let end = range.end as usize;
    let mut result = EmotionLabels::default();
    while start < end {
        check_cancelled(token)?;
        let remaining = &text[start..end];
        let part = &remaining[..remaining
            .char_indices()
            .nth(CHUNK_CHARS)
            .map_or(remaining.len(), |(i, _)| i)];
        if !plan::blank(part) {
            let prediction = session
                .predict(&text[chapter_start as usize..start], part)
                .await
                .ok_or(EmotionError::ModelUnavailable)?;
            append_labels(&mut result.emotions, prediction.emotions());
            append_labels(&mut result.tones, prediction.tones());
        }
        start += part.len();
    }
    Ok(result)
}
