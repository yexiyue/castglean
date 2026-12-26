//! Only comparable release measurements belong here. Legacy local timing
//! aggregates have no language key and cannot establish real-time performance.
use super::{Language, Purpose, hardware::ComputeTier, policy::CompatibilityEvidence};
use crate::{
    app_state::speech::SpeechPreference,
    engine::{InferenceDevice, ModelEntry},
};
use std::cmp::Reverse;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct Metrics {
    /// Accepted blind reviews only. Larger scores are better.
    pub score: Option<u16>,
    /// Real-time factor in thousandths. Smaller values are better.
    pub rtf: Option<u32>,
    pub style: bool,
}

struct Benchmark {
    backend: &'static str,
    model: &'static str,
    revision: &'static str,
    device: InferenceDevice,
    language: Language,
    purpose: Purpose,
    metrics: Metrics,
}

// Pending the controlled comparison in 1.3. Compatibility runs are not reviews.
const BENCHMARKS: &[Benchmark] = &[];

pub(crate) fn metrics(
    entry: &ModelEntry,
    revision: &str,
    device: InferenceDevice,
    language: Language,
    purpose: Purpose,
) -> Metrics {
    BENCHMARKS
        .iter()
        .find(|b| {
            b.backend == entry.backend
                && b.model == entry.model
                && b.revision == revision
                && b.device == device
                && b.language == language
                && b.purpose == purpose
        })
        .map_or_else(Metrics::default, |b| Metrics {
            style: b.metrics.style && entry.capabilities.narration_style,
            ..b.metrics
        })
}

pub(crate) fn resolve(
    saved: Option<SpeechPreference>,
    mut eligible: impl Iterator<Item = Metrics>,
) -> SpeechPreference {
    saved.unwrap_or_else(|| {
        if eligible.any(|m| m.score.is_some() && m.rtf.is_some()) {
            SpeechPreference::Quality
        } else {
            SpeechPreference::Balanced
        }
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Rank(u8, u32, Reverse<Option<u16>>, bool, u32, u8);

#[derive(Clone, Copy, Debug, serde::Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SpeechReason {
    Manual,
    Feedback,
    Quality,
    Realtime,
    Speed,
    Compact,
    Expressive,
    Compatible,
    Unverified,
}

impl Metrics {
    pub(crate) fn evaluate(
        self,
        mode: SpeechPreference,
        evidence: Option<CompatibilityEvidence>,
        device: InferenceDevice,
        tier: ComputeTier,
        min_tier: ComputeTier,
    ) -> (Rank, SpeechReason) {
        use SpeechPreference::*;
        let rtf = self.rtf.unwrap_or(u32::MAX);
        let quality = Reverse(self.score);
        let expressive = evidence.is_some_and(|e| e.preferred(device, tier, min_tier));
        let compact = evidence == Some(CompatibilityEvidence::Compact);
        let (fallback, reason) = if mode == Speed && compact {
            (0, SpeechReason::Compact)
        } else if mode != Speed && expressive {
            (0, SpeechReason::Expressive)
        } else if compact {
            (1, SpeechReason::Compact)
        } else if evidence.is_some() {
            (2, SpeechReason::Compatible)
        } else {
            (3, SpeechReason::Unverified)
        };
        match mode {
            Quality if self.score.is_some() => (
                Rank(0, 0, quality, !self.style, rtf, 0),
                SpeechReason::Quality,
            ),
            Balanced if rtf <= 1000 => (Rank(0, 0, quality, false, rtf, 0), SpeechReason::Realtime),
            Speed | Balanced if self.rtf.is_some() => {
                (Rank(1, rtf, quality, false, 0, 0), SpeechReason::Speed)
            }
            _ => (Rank(2, 0, Reverse(None), false, 0, fallback), reason),
        }
    }
}
