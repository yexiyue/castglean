//! Project attributed source spans into independently recoverable synthesis units.
use super::{
    AssemblyInput, Attribution, ByteRange, LineIndex, NarrationCue, NarrationRevision,
    NarrationStyle, PlanOptions, PlanTarget, PlannedUnit, ResolvedVoice, Span, UnitConfig, budget,
    segmentation, split_range,
};
use crate::tts_routing::Language;
use std::collections::{BTreeMap, HashMap};

/// Split at human annotations before applying punctuation or prosody. Nested
/// annotations take precedence over the wider default covering the same bytes.
pub(super) fn styled_ranges(
    text: &str,
    span: ByteRange,
    overrides: &BTreeMap<ByteRange, NarrationCue>,
) -> Vec<(ByteRange, Option<NarrationCue>)> {
    // Track the narrowest active annotation without scanning every cue for
    // each new interval. Use original lengths even when clipping to this span.
    let mut events = BTreeMap::new();
    for (r, &cue) in overrides {
        if r.start >= span.end {
            break;
        }
        let start = r.start.max(span.start);
        let end = r.end.min(span.end);
        if start >= end || text.get(start as usize..end as usize).is_none() {
            continue;
        }
        let key = (r.end - r.start, r.start);
        events.insert((start, key), Some(cue));
        events.insert((end, key), None);
    }
    let mut active = BTreeMap::new();
    let mut parts = Vec::new();
    let mut start = span.start;
    for ((end, key), cue) in events {
        if start < end {
            parts.push((ByteRange { start, end }, active.values().next().copied()));
            start = end;
        }
        if let Some(cue) = cue {
            active.insert(key, cue);
        } else {
            active.remove(&key);
        }
    }
    if start < span.end {
        parts.push((
            ByteRange {
                start,
                end: span.end,
            },
            None,
        ));
    }
    parts
}

impl ResolvedVoice<'_> {
    fn unit_config(
        &self,
        text: &str,
        planned: bool,
        explicit: Option<NarrationCue>,
        analyzed: Option<NarrationCue>,
        auto_style: bool,
    ) -> UnitConfig {
        let mut config = self.config.clone();
        // Planning targets are soft. Even an indivisible, oversized Chinese
        // phrase must reach the SDK's hard check instead of a second splitter.
        if planned {
            config.narration = Some(match Language::of(text) {
                Language::Chinese => NarrationRevision::ContinuousV2,
                _ => NarrationRevision::StableV1,
            });
        }
        // Confirmed mappings are independent of preset instructions and the
        // optional classifier. Plain explicitly cancels an analyzed cue.
        if let (Some(versions), Some(reference)) = (&self.versions, &mut config.reference) {
            let cue = explicit
                .or(analyzed)
                .filter(|cue| *cue != NarrationCue::Plain);
            reference.fingerprint = versions.select(cue).to_owned();
        } else if self.supports_style {
            config.style = match (explicit, auto_style, analyzed) {
                (Some(cue), _, _) => NarrationStyle::explicit(cue),
                (None, false, _) => NarrationStyle::Off {},
                (None, true, Some(cue)) => NarrationStyle::analyzed(cue),
                (None, true, None) => config.style,
            };
        }
        config
    }
}

pub(super) fn build_units(
    input: &AssemblyInput<'_>,
    segments: &[Span<'_>],
    first_target: &PlanTarget,
    voices: &HashMap<PlanTarget, ResolvedVoice<'_>>,
    lines: &LineIndex,
) -> Vec<PlannedUnit> {
    let text = input.text;
    let PlanOptions {
        overrides,
        auto_style,
        ..
    } = input.style;
    let mut units = Vec::new();
    for segment in segments {
        let unassigned = *segment.attribution == Attribution::Unassigned;
        let target = segment.target().unwrap_or_else(|| first_target.clone());
        let resolved = &voices[&target];
        let range = (*segment.range).clone();
        let engine = &resolved.config.engine;
        let limit = budget(&engine.backend, &engine.model);
        let uses_cues = resolved.supports_style
            || resolved
                .versions
                .as_ref()
                .is_some_and(|v| !v.mappings.is_empty());
        let spans = if unassigned || !uses_cues || overrides.is_empty() {
            vec![(range, None)]
        } else {
            styled_ranges(text, range, overrides)
        };
        let ranges = spans.into_iter().flat_map(|(span, cue)| {
            let parts = if unassigned {
                split_range(text, span)
                    .into_iter()
                    .map(|r| (r, Default::default()))
                    .collect()
            } else {
                segmentation::planned_ranges(text, span, input.style.cache, limit)
            };
            parts
                .into_iter()
                .map(move |(part, report)| (part, cue, report))
        });
        for (range, explicit, report) in ranges {
            let config = text
                .get(range.start as usize..range.end as usize)
                .filter(|slice| !unassigned && !slice.trim().is_empty())
                .map(|slice| {
                    let mut config = resolved.unit_config(
                        slice,
                        limit.is_some(),
                        explicit,
                        segment.cue,
                        auto_style,
                    );
                    let mut report = report;
                    if matches!(config.style, NarrationStyle::Off { .. }) {
                        report.tone_skip = Some(crate::generation::GenerationReport::skip_reason(
                            config.reference.is_some(),
                            resolved.supports_style,
                            auto_style,
                            input.version_id.is_some(),
                        ));
                    }
                    config.report = Some(report);
                    config
                });
            units.push(PlannedUnit {
                segment_id: segment.id.to_owned(),
                line: lines.at(range.start),
                range,
                target: target.clone(),
                voice: resolved.voice.to_owned(),
                config,
            });
        }
    }
    units
}
