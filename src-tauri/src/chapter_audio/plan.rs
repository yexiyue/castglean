//! 生成前检查与合成单元构建：纯核心（切分、归属解析、阻塞聚合）+ 数据库装配。
//!
//! 单元边界即进度、失败定位与持久化粒度。切分上限按 Kokoro 单次 forward
//! 预算（512 音素 / 30 s 采样）保守取 120 字符；原文不可变，单元字节范围
//! 精确分区每个 segment 范围。
use super::{
    group_voices::{self, GroupVoiceSetting},
    types::*,
};
use crate::chapter_analysis::{
    Attribution, ByteRange, Character, GroupSpeechMode, LineIndex, Segment,
};
use crate::voice_binding::{BindingTarget, BindingView, VoiceRef};
use std::collections::{BTreeSet, HashMap, HashSet};

mod preflight;
mod segmentation;
pub(super) use preflight::casting_scope;
pub(crate) use preflight::{Request, build};
pub(crate) use segmentation::split_range;

fn mode_for_version(version_id: Option<&str>) -> ChapterAudioMode {
    if version_id.is_some() {
        ChapterAudioMode::MultiRole
    } else {
        ChapterAudioMode::Narrator
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct UnitConfig {
    pub backend: String,
    pub model: String,
    pub device: SynthesisDevice,
    pub text_semantics: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<super::style::NarrationStyle>,
}

impl UnitConfig {
    #[cfg(test)]
    pub(super) fn fixture() -> Self {
        Self {
            backend: "kokoro".into(),
            model: "1.1-zh-g2pw".into(),
            device: SynthesisDevice::Cpu,
            text_semantics: "test-model:test-text".into(),
            style: None,
        }
    }

    /// Only pre-v14 runs lack a model summary. A missing config on newer
    /// spoken units is invalid, even if the run columns look usable.
    pub(super) fn stored(
        run: &crate::database::entity::chapter_audio_run::Model,
        unit: &crate::database::entity::chapter_audio_unit::Model,
    ) -> Option<Self> {
        match &unit.config {
            // Serde also accepts positional arrays for structs. Only JSON objects
            // belong to this column, even when the array fields happen to match.
            Some(value) if value.trim_start().starts_with('{') => {
                let config: Self = serde_json::from_str(value).ok()?;
                if let Some(style) = &config.style
                    && (run.mode != mode_for_version(run.analysis_version_id.as_deref()).as_str()
                        || !style.valid_for(&config)
                        || (unit.status == "done" && style.pending_prediction()))
                {
                    return None;
                }
                Some(config)
            }
            Some(_) => None,
            None if run.models.is_none() => Some(Self {
                backend: run.backend.clone(),
                model: run.model.clone(),
                device: SynthesisDevice::parse(&run.device)?,
                text_semantics: run.text_semantics.clone(),
                style: None,
            }),
            None => None,
        }
    }

    /// A saved direction is only meaningful within the original chapter.
    pub(super) fn stored_for_chapter(
        run: &crate::database::entity::chapter_audio_run::Model,
        unit: &crate::database::entity::chapter_audio_unit::Model,
        start: i32,
    ) -> Option<Self> {
        let start = u32::try_from(start).ok()?;
        Self::stored(run, unit).filter(|config| {
            config
                .style
                .as_ref()
                .is_none_or(|style| style.chapter_start == start)
        })
    }

    // Directions are per synthesis call, not part of the loaded engine.
    pub(super) fn same_engine(&self, other: &Self) -> bool {
        self.backend == other.backend
            && self.model == other.model
            && self.device == other.device
            && self.text_semantics == other.text_semantics
    }

    pub(super) fn matches_plan(&self, planned: &Self) -> bool {
        self.same_engine(planned)
            && match (&self.style, &planned.style) {
                (Some(saved), Some(requested)) => saved.matches_plan(requested),
                (None, None) => true,
                _ => false,
            }
    }

    pub(super) fn model_view(&self) -> ChapterAudioModel {
        ChapterAudioModel {
            backend: self.backend.clone(),
            model: self.model.clone(),
            device: self.device.as_str().into(),
        }
    }

    pub(crate) fn current(
        registry: &talechime::Registry,
        backend: &str,
        model: &str,
    ) -> Option<String> {
        let resolved = registry.resolve(backend, Some(model)).ok()?;
        Some(format!(
            "backend-owned-text-v2:{}:{}",
            resolved.revision(),
            resolved.text_semantics_revision()
        ))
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
    pub config: UnitConfig,
    pub empty: bool,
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
pub(crate) struct ModelFacts {
    pub ready: bool,
    pub preset: bool,
    pub style: Option<super::style::NarrationStyle>,
    pub device: Result<SynthesisDevice, ChapterAudioBlockerKind>,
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

/// 纯核心：segments + 绑定 + 目录事实 → 阻塞或合成单元计划。
/// 调用方保证 segments 已通过分析校验（覆盖、边界、角色已知）。
fn assemble_multirole(
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
    version_id: &str,
    segments: &[Segment],
    casting: Casting<'_>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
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
            override_voice: matches!(&segment.attribution,
                Attribution::Group { group, .. } if group_voices::effective(
                    group_settings, &group.id, Some(&segment.range), narrator_voice
                ).1),
        })
        .collect();
    assemble_spans(
        text,
        source,
        Some(version_id),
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

struct Span<'a> {
    id: &'a str,
    range: &'a ByteRange,
    attribution: &'a Attribution,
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
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
    version_id: Option<&str>,
    segments: &[Span<'_>],
    characters: &[Character],
    voice_for: impl Fn(&PlanTarget) -> Option<&'a VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
) -> Outcome {
    let lines = LineIndex::new(text);
    let (used, mut blockers) = collect_occurrences(text, segments, &lines);
    let names = names_of(characters);
    let voices = resolve_voices(&used, &names, &voice_for, facts_of, &mut blockers);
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
    let units = build_units(text, segments, first_target, &voices, &lines);
    Outcome::Ready(Plan {
        version_id: version_id.map(str::to_owned),
        source_id: source.source_id.clone(),
        source_sha256: source.sha256.clone(),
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
    config: UnitConfig,
}

fn resolve_voices<'a>(
    used: &TargetOccurrences,
    names: &HashMap<&str, &str>,
    voice_for: impl Fn(&PlanTarget) -> Option<&'a VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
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
                blockers.push(blocker(
                    ChapterAudioBlockerKind::VoiceNotPreset,
                    Some(id.clone()),
                ));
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
                        style,
                        ..
                    }) => {
                        voices.insert(
                            target.clone(),
                            ResolvedVoice {
                                voice,
                                config: UnitConfig {
                                    backend: backend.clone(),
                                    model: model.clone(),
                                    device: *device,
                                    text_semantics: text_semantics.clone(),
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

fn build_units(
    text: &str,
    segments: &[Span<'_>],
    first_target: &PlanTarget,
    voices: &HashMap<PlanTarget, ResolvedVoice<'_>>,
    lines: &LineIndex,
) -> Vec<PlannedUnit> {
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
            let mut config = resolved.config.clone();
            if empty {
                config.style = None;
            }
            units.push(PlannedUnit {
                segment_id: segment.id.to_owned(),
                line: lines.at(range.start),
                range,
                target: target.clone(),
                voice: resolved.voice.to_owned(),
                config,
                empty,
            });
        }
    }
    units
}

fn assemble_narrator(
    text: &str,
    source: &crate::chapter_analysis::SourceBinding,
    voice: Option<VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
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
            override_voice: false,
        })
        .collect::<Vec<_>>();
    assemble_spans(
        text,
        source,
        None,
        &spans,
        &[],
        |_| voice.as_ref(),
        facts_of,
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SynthesisDevice {
    Cpu,
    Cuda,
    Metal,
}

impl SynthesisDevice {
    pub(crate) fn for_model(
        app: &tauri::AppHandle,
        choice: Option<ChapterAudioDeviceChoice>,
        entry: &crate::engine::ModelEntry,
    ) -> Result<Self, ChapterAudioBlockerKind> {
        let cuda =
            choice.is_none() && crate::engine::cuda::preferred(app, &entry.backend, &entry.model);
        Self::select(choice, &entry.available_devices, cuda)
    }

    fn select(
        choice: Option<ChapterAudioDeviceChoice>,
        devices: &[crate::engine::InferenceDevice],
        cuda: bool,
    ) -> Result<Self, ChapterAudioBlockerKind> {
        use crate::engine::InferenceDevice as D;
        match choice {
            Some(ChapterAudioDeviceChoice::Metal) => devices
                .contains(&D::Metal)
                .then_some(Self::Metal)
                .ok_or(ChapterAudioBlockerKind::MetalUnavailable),
            None if cuda => Ok(Self::Cuda),
            None if devices.contains(&D::Metal) => Ok(Self::Metal),
            _ => devices
                .contains(&D::Cpu)
                .then_some(Self::Cpu)
                .ok_or(ChapterAudioBlockerKind::ResourceNotReady),
        }
    }

    pub(crate) fn parse(device: &str) -> Option<Self> {
        match device {
            "cpu" => Some(Self::Cpu),
            "cuda" => Some(Self::Cuda),
            "metal" => Some(Self::Metal),
            _ => None,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Cpu => "cpu",
            Self::Cuda => "cuda",
            Self::Metal => "metal",
        }
    }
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

    pub(super) fn models(&self) -> Vec<ChapterAudioModel> {
        let mut seen = HashSet::new();
        self.units
            .iter()
            .filter(|unit| !unit.empty)
            .map(|unit| &unit.config)
            .filter(|config| seen.insert((&config.backend, &config.model, config.device)))
            .map(UnitConfig::model_view)
            .collect()
    }

    pub(crate) fn summary(&self) -> ChapterAudioPlanSummary {
        let models = self.models();
        let single = models.first().filter(|_| models.len() == 1);
        ChapterAudioPlanSummary {
            backend: single
                .map(|model| model.backend.clone())
                .unwrap_or_default(),
            model: single.map(|model| model.model.clone()).unwrap_or_default(),
            models,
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
