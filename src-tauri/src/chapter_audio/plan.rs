//! 生成前检查与合成单元构建：纯核心（切分、归属解析、阻塞聚合）+ 数据库装配。
//!
//! 单元边界即进度、失败定位与持久化粒度。切分上限按 Kokoro 单次 forward
//! 预算（512 音素 / 30 s 采样）保守取 120 字符；原文不可变，单元字节范围
//! 精确分区每个 segment 范围。
use super::{
    group_voices::{self, GroupVoiceSetting},
    style::{NarrationCue, NarrationStyle},
    types::*,
};
use crate::chapter_analysis::{
    Attribution, ByteRange, Character, GroupSpeechMode, LineIndex, Segment,
};
use crate::engine::InferenceDevice;
use crate::voice_binding::{BindingTarget, BindingView, VoiceRef};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

pub(super) mod library;
mod preflight;
mod segmentation;
pub(super) use preflight::casting_scope;
pub(crate) use preflight::{Request, build};
pub(crate) use segmentation::split_range;

pub(super) fn mode_for_version(version_id: Option<&str>) -> ChapterAudioMode {
    if version_id.is_some() {
        ChapterAudioMode::MultiRole
    } else {
        ChapterAudioMode::Narrator
    }
}

/// Only these fields determine whether a loaded speech engine can be reused.
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct EngineConfig {
    pub backend: String,
    pub model: String,
    pub device: InferenceDevice,
    pub text_semantics: String,
}

impl EngineConfig {
    pub(super) fn model_view(&self) -> ChapterAudioModel {
        ChapterAudioModel {
            backend: self.backend.clone(),
            model: self.model.clone(),
            device: self.device.as_str().into(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reference {
    pub binding_id: String,
    pub binding_revision: u32,
    /// TaleChime reference/2 includes exact WAV bytes, transcript and description.
    pub id: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct UnitConfig {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<Reference>,
    pub engine: EngineConfig,
    pub style: NarrationStyle,
}

impl UnitConfig {
    pub(super) fn voice_ref(&self, voice: &str) -> VoiceRef {
        match &self.reference {
            Some(reference) => VoiceRef::Library {
                id: reference.id.clone(),
            },
            None => VoiceRef::Preset {
                backend: self.engine.backend.clone(),
                model: self.engine.model.clone(),
                voice: voice.into(),
            },
        }
    }

    pub(super) fn matches_plan(&self, planned: &Self) -> bool {
        self.reference == planned.reference
            && self.engine == planned.engine
            && self.style.matches_plan(&planned.style)
    }

    #[cfg(test)]
    pub(super) fn fixture() -> Self {
        Self {
            reference: None,
            engine: EngineConfig {
                backend: "kokoro".into(),
                model: "1.1-zh-g2pw".into(),
                device: InferenceDevice::Cpu,
                text_semantics: "test-model:test-text".into(),
            },
            style: NarrationStyle::Off {},
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum PlanTarget {
    Binding(BindingTarget),
    Group {
        id: String,
        name: String,
        mode: GroupSpeechMode,
        override_range: Option<ByteRange>,
    },
}

impl From<BindingTarget> for PlanTarget {
    fn from(target: BindingTarget) -> Self {
        Self::Binding(target)
    }
}

impl PlanTarget {
    pub(super) fn columns(&self) -> (&str, &str) {
        match self {
            Self::Binding(target) => target.columns(),
            Self::Group { id, mode, .. } => (
                match mode {
                    GroupSpeechMode::Chorus => "group_chorus",
                    GroupSpeechMode::Anonymous => "group_anonymous",
                },
                id,
            ),
        }
    }

    fn group_id(&self) -> Option<&str> {
        match self {
            Self::Group { id, .. } => Some(id),
            Self::Binding(_) => None,
        }
    }

    fn character_id(&self) -> Option<&str> {
        match self {
            Self::Binding(target) => target.character_id(),
            Self::Group { .. } => None,
        }
    }

    fn display_name(&self, names: &HashMap<&str, &str>) -> Option<String> {
        match self {
            Self::Group { name, .. } => Some(name.clone()),
            Self::Binding(target) => target
                .character_id()
                .and_then(|id| names.get(id))
                .map(|name| (*name).to_owned()),
        }
    }
}

#[derive(Clone)]
pub(crate) struct PlannedUnit {
    pub segment_id: String,
    pub range: ByteRange,
    /// 单元起点的源文件行号（零基），用于定位而不重读原文。
    pub line: u32,
    pub target: PlanTarget,
    pub voice: String,
    /// Whitespace retains its source coordinates without an execution request.
    pub(super) config: Option<UnitConfig>,
}

#[derive(Clone)]
pub(crate) struct Plan {
    pub version_id: Option<String>,
    pub source_id: String,
    pub source_sha256: String,
    pub units: Vec<PlannedUnit>,
}

pub(crate) enum Outcome {
    Blocked(Vec<ChapterAudioBlocker>),
    Ready(Plan),
}

/// 引擎目录事实的纯投影；真实目录由装配层提供。
#[derive(Clone)]
struct ModelFacts {
    pub ready: bool,
    pub preset: bool,
    pub supports_style: bool,
    pub style: NarrationStyle,
    pub device: Result<InferenceDevice, ChapterAudioBlockerKind>,
    pub voices: Vec<String>,
    /// 资源状态短标签（Missing/Downloading/...），用于阻塞详情。
    pub state: String,
    pub text_semantics: String,
}

struct Occurrence {
    count: u32,
    range: ByteRange,
    line: u32,
    segment_id: String,
}

fn bump(slot: &mut Option<Occurrence>, segment: &Span<'_>, line: u32) {
    match slot {
        Some(occ) => occ.count += 1,
        None => {
            *slot = Some(Occurrence {
                count: 1,
                range: segment.range.clone(),
                line,
                segment_id: segment.id.to_owned(),
            });
        }
    }
}

fn names_of(characters: &[Character]) -> HashMap<&str, &str> {
    characters
        .iter()
        .map(|c| (c.id.as_str(), c.display_name.as_str()))
        .collect()
}

pub(super) fn narrator_binding(bindings: &[BindingView]) -> Option<&VoiceRef> {
    bindings
        .iter()
        .find(|binding| binding.target == BindingTarget::Narrator)
        .and_then(|binding| binding.voice.as_ref())
}

struct Casting<'a> {
    characters: &'a [Character],
    bindings: &'a [BindingView],
    group_settings: &'a [GroupVoiceSetting],
}

#[derive(Clone, Copy)]
struct PlanOptions<'a> {
    choices: &'a library::Choices,
    overrides: &'a BTreeMap<ByteRange, NarrationCue>,
    auto_style: bool,
}

/// 纯核心：segments + 绑定 + 目录事实 → 阻塞或合成单元计划。
/// 调用方保证 segments 已通过分析校验（覆盖、边界、角色已知）。
fn assemble_multirole(
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
    version_id: &str,
    segments: &[Segment],
    casting: Casting<'_>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
    style: PlanOptions<'_>,
) -> Outcome {
    let Casting {
        characters,
        bindings,
        group_settings,
    } = casting;
    let narrator_voice = narrator_binding(bindings);
    let spans: Vec<_> = segments
        .iter()
        .map(|segment| Span {
            id: &segment.id,
            range: &segment.range,
            attribution: &segment.attribution,
            cue: segment.cue,
            override_voice: matches!(&segment.attribution,
                Attribution::Group { group, .. } if group_voices::effective(
                    group_settings, &group.id, Some(&segment.range), narrator_voice
                ).1),
        })
        .collect();
    assemble_spans(
        AssemblyInput {
            text,
            source,
            version_id: Some(version_id),
            groups: group_settings,
            style,
        },
        &spans,
        characters,
        |target| match target {
            PlanTarget::Binding(target) => bindings
                .iter()
                .find(|binding| &binding.target == target)?
                .voice
                .as_ref(),
            PlanTarget::Group {
                id, override_range, ..
            } => {
                group_voices::effective(group_settings, id, override_range.as_ref(), narrator_voice)
                    .0
            }
        },
        facts_of,
    )
}

struct AssemblyInput<'a> {
    text: &'a str,
    source: &'a crate::chapter_analysis::SourceBinding,
    version_id: Option<&'a str>,
    style: PlanOptions<'a>,
    groups: &'a [GroupVoiceSetting],
}

struct Span<'a> {
    id: &'a str,
    range: &'a ByteRange,
    attribution: &'a Attribution,
    cue: Option<NarrationCue>,
    override_voice: bool,
}

impl Span<'_> {
    fn target(&self) -> Option<PlanTarget> {
        match self.attribution {
            Attribution::Narrator => Some(BindingTarget::Narrator.into()),
            Attribution::Resolved { character_id } => Some(
                BindingTarget::Character {
                    character_id: character_id.clone(),
                }
                .into(),
            ),
            Attribution::Group { group, mode } => Some(PlanTarget::Group {
                id: group.id.clone(),
                name: group.name.clone(),
                mode: *mode,
                override_range: self.override_voice.then(|| self.range.clone()),
            }),
            _ => None,
        }
    }
}

fn assemble_spans<'a>(
    input: AssemblyInput<'_>,
    segments: &[Span<'_>],
    characters: &[Character],
    voice_for: impl Fn(&PlanTarget) -> Option<&'a VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
) -> Outcome {
    let lines = LineIndex::new(input.text);
    let (used, mut blockers) = collect_occurrences(input.text, segments, &lines);
    let names = names_of(characters);
    let voices = resolve_voices(&used, &names, &voice_for, facts_of, &input, &mut blockers);
    if !blockers.is_empty() {
        return Outcome::Blocked(blockers);
    }
    let Some((first_target, _)) = used.first() else {
        return Outcome::Blocked(vec![ChapterAudioBlocker {
            kind: ChapterAudioBlockerKind::NoAnalysis,
            count: 1,
            line: 0,
            range: None,
            segment_id: None,
            group_id: None,
            character_id: None,
            character_name: None,
            detail: None,
        }]);
    };
    let units = build_units(&input, segments, first_target, &voices, &lines);
    Outcome::Ready(Plan {
        version_id: input.version_id.map(str::to_owned),
        source_id: input.source.source_id.clone(),
        source_sha256: input.source.sha256.clone(),
        units,
    })
}

type TargetOccurrences = Vec<(PlanTarget, Occurrence)>;

fn note_target(used: &mut TargetOccurrences, target: PlanTarget, segment: &Span<'_>, line: u32) {
    if let Some((_, occurrence)) = used.iter_mut().find(|(existing, _)| *existing == target) {
        occurrence.count += 1;
    } else {
        used.push((
            target,
            Occurrence {
                count: 1,
                range: segment.range.clone(),
                line,
                segment_id: segment.id.to_owned(),
            },
        ));
    }
}

fn collect_occurrences(
    text: &str,
    segments: &[Span<'_>],
    lines: &LineIndex,
) -> (TargetOccurrences, Vec<ChapterAudioBlocker>) {
    let mut blockers: Vec<ChapterAudioBlocker> = Vec::new();
    let mut unknown = None;
    let mut unassigned = None;
    let mut ambiguous = None;
    let mut invalid = None;
    // 依首次出现顺序记录每个用到的目标（旁白/角色）。
    let mut used: Vec<(PlanTarget, Occurrence)> = Vec::new();

    for segment in segments {
        let line = lines.at(segment.range.start);
        if let Some(target) = segment.target() {
            note_target(&mut used, target, segment, line);
            continue;
        }
        match segment.attribution {
            Attribution::Unassigned => {
                if text[segment.range.start as usize..segment.range.end as usize]
                    .chars()
                    .any(|ch| !ch.is_whitespace() && ch != '\u{feff}')
                {
                    bump(&mut unassigned, segment, line);
                }
            }
            Attribution::Unknown => bump(&mut unknown, segment, line),
            Attribution::Ambiguous { .. } => bump(&mut ambiguous, segment, line),
            _ => bump(&mut invalid, segment, line),
        }
    }

    for (occ, kind) in [
        (unknown, ChapterAudioBlockerKind::UnknownAttribution),
        (unassigned, ChapterAudioBlockerKind::UnassignedAttribution),
        (ambiguous, ChapterAudioBlockerKind::AmbiguousAttribution),
        (invalid, ChapterAudioBlockerKind::AnalysisInvalid),
    ] {
        if let Some(occ) = occ {
            blockers.push(ChapterAudioBlocker {
                kind,
                count: occ.count,
                line: occ.line,
                range: Some(occ.range),
                segment_id: Some(occ.segment_id),
                group_id: None,
                character_id: None,
                character_name: None,
                detail: None,
            });
        }
    }

    (used, blockers)
}

struct ResolvedVoice<'a> {
    voice: &'a str,
    supports_style: bool,
    config: UnitConfig,
}

fn resolve_voices<'a>(
    used: &TargetOccurrences,
    names: &HashMap<&str, &str>,
    voice_for: impl Fn(&PlanTarget) -> Option<&'a VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
    input: &AssemblyInput<'_>,
    blockers: &mut Vec<ChapterAudioBlocker>,
) -> HashMap<PlanTarget, ResolvedVoice<'a>> {
    let mut facts = HashMap::new();
    let mut voices = HashMap::new();
    // Keep attribution/binding issues ahead of model issues in the same preflight.
    let mut model_blockers = Vec::new();
    for (target, occ) in used {
        let character_id = target.character_id().map(str::to_owned);
        let character_name = target.display_name(names);
        let blocker = |kind, detail| ChapterAudioBlocker {
            kind,
            count: occ.count,
            line: occ.line,
            range: Some(occ.range.clone()),
            segment_id: Some(occ.segment_id.clone()),
            group_id: target.group_id().map(str::to_owned),
            character_id: character_id.clone(),
            character_name: character_name.clone(),
            detail,
        };
        match voice_for(target) {
            None => blockers.push(blocker(ChapterAudioBlockerKind::MissingBinding, None)),
            Some(VoiceRef::Library { id }) => {
                let owner = match target {
                    PlanTarget::Binding(owner) => owner,
                    PlanTarget::Group {
                        id: group,
                        override_range,
                        ..
                    } if group_voices::effective(
                        input.groups,
                        group,
                        override_range.as_ref(),
                        None,
                    )
                    .0
                    .is_some() =>
                    {
                        blockers.push(blocker(
                            ChapterAudioBlockerKind::VoiceNotPreset,
                            Some(format!("{id}（群体音色缺少已确认的克隆组合）")),
                        ));
                        continue;
                    }
                    PlanTarget::Group { .. } => &BindingTarget::Narrator,
                };
                match input.style.choices.get(owner) {
                    Some(Ok(config)) if config.reference.as_ref().is_some_and(|r| r.id == *id) => {
                        voices.insert(
                            target.clone(),
                            ResolvedVoice {
                                voice: id,
                                supports_style: false,
                                config: config.clone(),
                            },
                        );
                    }
                    Some(Err((kind, detail))) => {
                        model_blockers.push(blocker(*kind, Some(detail.clone())))
                    }
                    _ => blockers.push(blocker(
                        ChapterAudioBlockerKind::VoiceMissing,
                        Some(format!("{id}（请先试听并确认克隆模型）")),
                    )),
                }
            }
            Some(VoiceRef::Preset {
                backend,
                model,
                voice,
            }) => {
                match facts
                    .entry((backend, model))
                    .or_insert_with(|| check_model(backend, model, &facts_of))
                {
                    Err(detail) => model_blockers.push(blocker(
                        ChapterAudioBlockerKind::ResourceNotReady,
                        Some(detail.clone()),
                    )),
                    Ok(fact) if !fact.voices.contains(voice) => model_blockers.push(blocker(
                        ChapterAudioBlockerKind::VoiceMissing,
                        Some(format!("{backend}/{model}/{voice}")),
                    )),
                    Ok(ModelFacts {
                        device: Err(kind), ..
                    }) => model_blockers.push(blocker(*kind, Some(format!("{backend}/{model}")))),
                    Ok(ModelFacts {
                        device: Ok(device),
                        text_semantics,
                        supports_style,
                        style,
                        ..
                    }) => {
                        voices.insert(
                            target.clone(),
                            ResolvedVoice {
                                voice,
                                supports_style: *supports_style,
                                config: UnitConfig {
                                    reference: None,
                                    engine: EngineConfig {
                                        backend: backend.clone(),
                                        model: model.clone(),
                                        device: *device,
                                        text_semantics: text_semantics.clone(),
                                    },
                                    style: style.clone(),
                                },
                            },
                        );
                    }
                }
            }
        }
    }
    blockers.extend(model_blockers);
    voices
}

fn check_model(
    backend: &str,
    model: &str,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
) -> Result<ModelFacts, String> {
    let combo = format!("{backend}/{model}");
    let facts = facts_of(backend, model).ok_or_else(|| combo.clone())?;
    if !facts.ready {
        return Err(format!("{combo}（{}）", facts.state));
    }
    if !facts.preset {
        return Err(format!("{combo}（无预置音色）"));
    }
    Ok(facts)
}

fn resolve_override(
    overrides: &BTreeMap<ByteRange, NarrationCue>,
    unit_range: &ByteRange,
    span_range: &ByteRange,
) -> Option<NarrationCue> {
    if let Some(&cue) = overrides
        .get(unit_range)
        .or_else(|| overrides.get(span_range))
    {
        return Some(cue);
    }
    let mut enclosing: Option<(u32, NarrationCue)> = None;
    let mut overlapping: Option<(u32, NarrationCue)> = None;
    for (range, &cue) in overrides {
        if range.start >= unit_range.end {
            break;
        }
        if range.end <= unit_range.start {
            continue;
        }
        if range.start <= unit_range.start && range.end >= unit_range.end {
            let span_len = range.end - range.start;
            if enclosing.is_none_or(|(best_len, _)| span_len < best_len) {
                enclosing = Some((span_len, cue));
            }
            continue;
        }
        let overlap = range.end.min(unit_range.end) - range.start.max(unit_range.start);
        if overlapping.is_none_or(|(best_overlap, _)| overlap > best_overlap) {
            overlapping = Some((overlap, cue));
        }
    }
    enclosing.or(overlapping).map(|(_, cue)| cue)
}

fn build_units(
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
        for range in split_range(text, (*segment.range).clone()) {
            let empty = unassigned
                || text
                    .get(range.start as usize..range.end as usize)
                    .is_none_or(|s| s.trim().is_empty());
            let config = (!empty).then(|| {
                let mut config = resolved.config.clone();
                if resolved.supports_style {
                    if let Some(cue) = resolve_override(overrides, &range, segment.range) {
                        config.style = NarrationStyle::explicit(cue);
                    } else if auto_style && let Some(cue) = segment.cue {
                        config.style = NarrationStyle::analyzed(cue);
                    } else if !auto_style {
                        config.style = NarrationStyle::Off {};
                    }
                }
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

pub(crate) fn narrator_unit_ranges(
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
) -> Vec<ByteRange> {
    let range = ByteRange {
        start: source.start,
        end: source.end,
    };
    segmentation::narrator_ranges(text, range)
        .into_iter()
        .flat_map(|span| split_range(text, span))
        .filter(|unit| {
            text.get(unit.start as usize..unit.end as usize)
                .is_some_and(|slice| !slice.trim().is_empty())
        })
        .collect()
}

fn assemble_narrator(
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
    voice: Option<VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
    style: PlanOptions<'_>,
) -> Outcome {
    let id = format!(
        "narrator:{}:{}:{}",
        source.source_id, source.start, source.end
    );
    let range = ByteRange {
        start: source.start,
        end: source.end,
    };
    let ranges = segmentation::narrator_ranges(text, range);
    let spans = ranges
        .iter()
        .map(|range| Span {
            id: &id,
            range,
            attribution: &Attribution::Narrator,
            cue: None,
            override_voice: false,
        })
        .collect::<Vec<_>>();
    assemble_spans(
        AssemblyInput {
            text,
            source,
            version_id: None,
            groups: &[],
            style,
        },
        &spans,
        &[],
        |_| voice.as_ref(),
        facts_of,
    )
}

impl Plan {
    pub(super) fn matches_source(&self, source: &crate::chapter_analysis::SourceBinding) -> bool {
        self.source_id == source.source_id
            && self.source_sha256 == source.sha256
            && self.units.first().map(|unit| unit.range.start) == Some(source.start)
            && self.units.last().map(|unit| unit.range.end) == Some(source.end)
    }

    pub(crate) fn mode(&self) -> ChapterAudioMode {
        mode_for_version(self.version_id.as_deref())
    }

    pub(super) fn engines(&self) -> impl Iterator<Item = &EngineConfig> {
        let mut seen = HashSet::new();
        self.units
            .iter()
            .filter_map(|unit| unit.config.as_ref().map(|config| &config.engine))
            .filter(move |&engine| seen.insert(engine))
    }

    pub(super) fn models(&self) -> Vec<ChapterAudioModel> {
        self.engines().map(EngineConfig::model_view).collect()
    }

    pub(crate) fn summary(&self) -> ChapterAudioPlanSummary {
        ChapterAudioPlanSummary {
            models: self.models(),
            unit_count: self.units.len() as u32,
            narration_units: self
                .units
                .iter()
                .filter(|u| matches!(u.target, PlanTarget::Binding(BindingTarget::Narrator)))
                .count() as u32,
            character_count: self
                .units
                .iter()
                .filter_map(|u| u.target.character_id())
                .collect::<BTreeSet<_>>()
                .len() as u32,
        }
    }
}

#[cfg(test)]
#[path = "plan_test.rs"]
mod tests;
