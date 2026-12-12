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
    Attribution, ByteRange, Character, GroupSpeechMode, Segment, line_at,
};
use crate::voice_binding::{BindingTarget, BindingView, VoiceRef};
use std::collections::{BTreeSet, HashMap, HashSet};

/// 单元文本上限（字符，含标点）。约 26 s @ 4.6 字/秒，留出预算余量。
pub(crate) const MAX_UNIT_CHARS: usize = 120;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct UnitConfig {
    pub backend: String,
    pub model: String,
    pub device: SynthesisDevice,
    pub text_semantics: String,
}

impl UnitConfig {
    pub(super) fn stored(
        run: &crate::database::entity::chapter_audio_run::Model,
        unit: &crate::database::entity::chapter_audio_unit::Model,
    ) -> Option<Self> {
        match &unit.config {
            Some(value) => serde_json::from_str(value).ok(),
            None if run.models.is_none() => Some(Self {
                backend: run.backend.clone(),
                model: run.model.clone(),
                device: SynthesisDevice::parse(&run.device)?,
                text_semantics: run.text_semantics.clone(),
            }),
            None => None,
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
    pub config: Option<UnitConfig>,
    pub empty: bool,
}

#[derive(Clone)]
pub(crate) struct Plan {
    pub version_id: Option<String>,
    pub source_id: String,
    pub source_sha256: String,
    pub backend: String,
    pub model: String,
    pub device: SynthesisDevice,
    pub text_semantics: String,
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
    pub device: Result<SynthesisDevice, ChapterAudioBlockerKind>,
    pub voices: Vec<String>,
    /// 资源状态短标签（Missing/Downloading/...），用于阻塞详情。
    pub state: String,
    pub text_semantics: String,
}

fn is_sentence_end(c: char) -> bool {
    matches!(c, '。' | '！' | '？' | '；' | '…' | '\n' | '!' | '?' | ';')
}

fn is_closer(c: char) -> bool {
    matches!(c, '”' | '』' | '」' | '》' | '）' | '"' | ')' | '’')
}

fn safe_text_boundary(left: char, right: char) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric();
    let digit = |c: char| c.is_ascii_digit() || ('０'..='９').contains(&c);
    !((word(left) && word(right))
        || (left.is_ascii_alphabetic() && matches!(right, '\'' | '’' | '-'))
        || (matches!(left, '\'' | '’' | '-') && right.is_ascii_alphabetic())
        || (digit(left) && (digit(right) || ".%％/".contains(right)))
        || (digit(right) && ".-/".contains(left)))
}

/// 句读边界切分：以 `MAX_UNIT_CHARS` 为目标，相邻单元范围连续，拼接等于
/// 整个 segment 范围。优先在句读和安全字符边界切分；不可分的长词可超过目标长度，
/// 由引擎按自身预算处理。整段空白返回单个覆盖范围。
pub(crate) fn split_range(text: &str, range: ByteRange) -> Vec<ByteRange> {
    let Some(slice) = text.get(range.start as usize..range.end as usize) else {
        return vec![range];
    };
    if slice.trim().is_empty() {
        return vec![range];
    }
    // 先标记所有允许的切分点（句末标点及其后引号/括号收尾）。
    let mut allowed: Vec<usize> = Vec::new();
    let mut closable = false;
    for (i, c) in slice.char_indices() {
        // 句末标点开启一个可切点，其后紧跟的收尾引号/括号延续它。
        closable = is_sentence_end(c) || (closable && is_closer(c));
        if closable {
            allowed.push(i + c.len_utf8());
        }
    }
    let mut units: Vec<(usize, usize)> = Vec::new();
    let mut unit_start = 0usize;
    let mut chars = 0usize;
    let mut last_cut = 0usize;
    let mut last_safe = 0usize;
    let mut allowed_from = 0usize;
    for (i, c) in slice.char_indices() {
        chars += 1;
        let char_end = i + c.len_utf8();
        let safe = slice[char_end..]
            .chars()
            .next()
            .is_none_or(|next| safe_text_boundary(c, next));
        if safe {
            last_safe = char_end;
        }
        while allowed_from < allowed.len() && allowed[allowed_from] < char_end {
            allowed_from += 1;
        }
        if allowed_from < allowed.len() && allowed[allowed_from] == char_end {
            if safe {
                last_cut = char_end;
            }
            allowed_from += 1;
        }
        if chars >= MAX_UNIT_CHARS {
            let cut = if last_cut > unit_start {
                last_cut
            } else {
                last_safe
            };
            if cut <= unit_start {
                continue;
            }
            units.push((unit_start, cut));
            unit_start = cut;
            // 回退到句读时，切点之后的字符已经扫描过，仍属于下一单元。
            chars = slice[cut..char_end].chars().count();
            last_cut = 0;
            last_safe = 0;
        }
    }
    if unit_start < slice.len() {
        if let Some((start, end)) = units.last_mut()
            && slice[unit_start..].trim().is_empty()
            && slice[*start..].chars().count() <= MAX_UNIT_CHARS
        {
            // 末尾空白并入上一单元，保持分区精确且不产生空白单元。
            *end = slice.len();
        } else {
            units.push((unit_start, slice.len()));
        }
    }
    units
        .into_iter()
        .map(|(start, end)| ByteRange {
            start: range.start + start as u32,
            end: range.start + end as u32,
        })
        .collect()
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
    let (used, mut blockers) = collect_occurrences(text, segments);
    let names = names_of(characters);
    let (configs, voices) = resolve_voices(&used, &names, &voice_for, facts_of, &mut blockers);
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
    let first = &configs[first_target];
    let units = build_units(text, segments, first_target, &configs, &voices);
    Outcome::Ready(Plan {
        version_id: version_id.map(str::to_owned),
        source_id: source.source_id.clone(),
        source_sha256: source.sha256.clone(),
        text_semantics: first.text_semantics.clone(),
        backend: first.backend.clone(),
        model: first.model.clone(),
        device: first.device,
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
) -> (TargetOccurrences, Vec<ChapterAudioBlocker>) {
    let mut blockers: Vec<ChapterAudioBlocker> = Vec::new();
    let mut unknown = None;
    let mut unassigned = None;
    let mut ambiguous = None;
    let mut invalid = None;
    // 依首次出现顺序记录每个用到的目标（旁白/角色）。
    let mut used: Vec<(PlanTarget, Occurrence)> = Vec::new();

    for segment in segments {
        let line = line_at(text, segment.range.start);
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

fn resolve_voices<'a>(
    used: &TargetOccurrences,
    names: &HashMap<&str, &str>,
    voice_for: impl Fn(&PlanTarget) -> Option<&'a VoiceRef>,
    facts_of: impl Fn(&str, &str) -> Option<ModelFacts>,
    blockers: &mut Vec<ChapterAudioBlocker>,
) -> (HashMap<PlanTarget, UnitConfig>, HashMap<PlanTarget, String>) {
    let mut facts = HashMap::new();
    let mut configs = HashMap::new();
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
                        ..
                    }) => {
                        configs.insert(
                            target.clone(),
                            UnitConfig {
                                backend: backend.clone(),
                                model: model.clone(),
                                device: *device,
                                text_semantics: text_semantics.clone(),
                            },
                        );
                        voices.insert(target.clone(), voice.clone());
                    }
                }
            }
        }
    }
    blockers.extend(model_blockers);
    (configs, voices)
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
    configs: &HashMap<PlanTarget, UnitConfig>,
    voices: &HashMap<PlanTarget, String>,
) -> Vec<PlannedUnit> {
    let mut units = Vec::new();
    for segment in segments {
        let unassigned = *segment.attribution == Attribution::Unassigned;
        let target = segment.target().unwrap_or_else(|| first_target.clone());
        let voice = voices.get(&target).cloned().unwrap_or_default();
        for range in split_range(text, (*segment.range).clone()) {
            let empty = unassigned
                || text
                    .get(range.start as usize..range.end as usize)
                    .is_none_or(|s| s.trim().is_empty());
            units.push(PlannedUnit {
                segment_id: segment.id.to_owned(),
                line: line_at(text, range.start),
                range,
                target: target.clone(),
                voice: voice.clone(),
                config: (!empty).then(|| configs[&target].clone()),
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
    // Keep the opening sentence short enough to hear while later units synthesize.
    // The regular splitter still enforces its safe boundaries on both ranges.
    let mut ranges = vec![range.clone()];
    if let Some(chapter) = text.get(range.start as usize..range.end as usize) {
        let mut seen = 0;
        for (offset, c) in chapter.char_indices() {
            if !c.is_whitespace() {
                seen += 1;
            }
            if seen < 4 || !is_sentence_end(c) {
                continue;
            }
            let after = offset + c.len_utf8();
            let tail = &chapter[after..];
            let remaining = tail.trim_start_matches(|c: char| is_closer(c) || c.is_whitespace());
            if !remaining.is_empty() {
                let cut = range.end - remaining.len() as u32;
                ranges[0].end = cut;
                ranges.push(ByteRange {
                    start: cut,
                    end: range.end,
                });
            }
            break;
        }
    }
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

use crate::chapter_analysis::{AnalysisError, validate_analysis};
use sea_orm::ConnectionTrait;
use std::path::Path;

impl From<AnalysisError> for ChapterAudioError {
    fn from(error: AnalysisError) -> Self {
        match error {
            AnalysisError::NotFound => Self::NotFound,
            AnalysisError::ReadFailed => Self::ReadFailed,
            AnalysisError::SourceChanged | AnalysisError::InvalidData | AnalysisError::Conflict => {
                Self::InvalidData
            }
            _ => Self::ReadFailed,
        }
    }
}

impl From<crate::voice_binding::BindingError> for ChapterAudioError {
    fn from(_: crate::voice_binding::BindingError) -> Self {
        Self::ReadFailed
    }
}

fn resource_state_label(state: &crate::engine::ResourceState) -> String {
    match serde_json::to_value(state) {
        Ok(serde_json::Value::String(label)) => label,
        Ok(serde_json::Value::Object(map)) => map
            .keys()
            .next()
            .cloned()
            .unwrap_or_else(|| "Unknown".into()),
        _ => "Unknown".into(),
    }
}

/// Limit resource scans to presets used by this plan.
async fn model_facts<F>(
    engine: &crate::engine::EngineState,
    voices: Vec<&VoiceRef>,
    select: F,
) -> Result<impl Fn(&str, &str) -> Option<ModelFacts> + use<F>, ChapterAudioError>
where
    F: Fn(&crate::engine::ModelEntry, &str) -> Result<SynthesisDevice, ChapterAudioBlockerKind>,
{
    let requested: BTreeSet<_> = voices
        .into_iter()
        .filter_map(|voice| match voice {
            VoiceRef::Preset { backend, model, .. } => Some((backend.as_str(), model.as_str())),
            VoiceRef::Library { .. } => None,
        })
        .collect();
    let entries = crate::engine::catalog::list_matching_models(engine, |backend, model| {
        requested.contains(&(backend, model))
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?;
    let registry = engine
        .registry()
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    let entries: Vec<_> = entries
        .into_iter()
        .filter_map(|entry| {
            let text_semantics = UnitConfig::current(&registry, &entry.backend, &entry.model)?;
            let facts = ModelFacts {
                device: select(&entry, &text_semantics),
                text_semantics,
                ready: entry.resource == crate::engine::ResourceState::Ready,
                preset: entry.capabilities.preset,
                voices: entry
                    .voice_catalog
                    .into_iter()
                    .map(|voice| voice.id)
                    .collect(),
                state: resource_state_label(&entry.resource),
            };
            Some((entry.backend, entry.model, facts))
        })
        .collect();
    Ok(move |backend: &str, model: &str| {
        entries
            .iter()
            .find(|(entry_backend, entry_model, _)| {
                entry_backend == backend && entry_model == model
            })
            .map(|(_, _, facts)| facts.clone())
    })
}

fn listening_fallback(segment: &Segment, text: &str) -> bool {
    matches!(
        segment.attribution,
        Attribution::Unknown | Attribution::Ambiguous { .. } | Attribution::Unassigned
    ) && text[segment.range.start as usize..segment.range.end as usize]
        .chars()
        .any(|ch| !ch.is_whitespace())
}

fn casting_targets(
    segments: &[Segment],
    groups: &[GroupVoiceSetting],
    text: &str,
) -> Vec<BindingTarget> {
    let mut seen = std::collections::HashSet::new();
    segments
        .iter()
        .filter_map(|segment| {
            let target = match &segment.attribution {
                Attribution::Narrator => BindingTarget::Narrator,
                Attribution::Resolved { character_id } => BindingTarget::Character {
                    character_id: character_id.clone(),
                },
                Attribution::Group { group, .. }
                    if group_voices::effective(groups, &group.id, Some(&segment.range), None)
                        .0
                        .is_none() =>
                {
                    BindingTarget::Narrator
                }
                _ if listening_fallback(segment, text) => BindingTarget::Narrator,
                _ => return None,
            };
            seen.insert(target.clone()).then_some(target)
        })
        .collect()
}

pub(super) async fn casting_scope(
    db: &impl ConnectionTrait,
    root: &Path,
    source: &crate::chapter_analysis::SourceBinding,
) -> Result<crate::voice_binding::CastingScope, ChapterAudioError> {
    let state = crate::chapter_analysis::analysis_state(db, &source.project_id, &source.chapter_id)
        .await?
        .ok_or(ChapterAudioError::Conflict)?;
    let version = crate::chapter_analysis::analysis_version(
        db,
        &source.project_id,
        &state.current_version_id,
    )
    .await?;
    if version.dependencies.source != *source {
        return Err(ChapterAudioError::Conflict);
    }
    let text = crate::chapter_analysis::read_analysis_text(root, source)?;
    let characters = crate::chapter_analysis::analysis_characters(db, &source.project_id).await?;
    validate_analysis(&version, &text, &characters)?;
    let groups = group_voices::read(db, source).await?;
    Ok(crate::voice_binding::CastingScope {
        version_id: Some(state.current_version_id),
        targets: casting_targets(&version.segments, &groups, &text),
    })
}

/// 装配：采用分析 + 不可变来源 + 绑定 + 引擎目录 → 阻塞或计划。
/// 在 blocking 上下文调用（读来源文件与磁盘盘点）。
pub(crate) async fn build(
    db: &impl ConnectionTrait,
    root: &Path,
    engine: &crate::engine::EngineState,
    project_id: &str,
    chapter_id: &str,
    input: ChapterAudioInput,
    select: impl Fn(
        &crate::engine::ModelEntry,
        crate::tts_routing::Language,
        &str,
    ) -> Result<SynthesisDevice, ChapterAudioBlockerKind>,
) -> Result<Outcome, ChapterAudioError> {
    let binding = crate::chapter_analysis::analysis_binding(db, project_id, chapter_id).await?;
    let text = crate::chapter_analysis::read_analysis_text(root, &binding)?;
    let chapter = text
        .get(binding.start as usize..binding.end as usize)
        .filter(|chapter| !chapter.is_empty())
        .ok_or(ChapterAudioError::InvalidData)?;
    let language = crate::tts_routing::Language::of(chapter);
    let select =
        |entry: &crate::engine::ModelEntry, revision: &str| select(entry, language, revision);
    if let ChapterAudioInput::Narrator { voice, .. } = input {
        let facts = model_facts(engine, voice.iter().collect(), select).await?;
        return Ok(assemble_narrator(&text, &binding, voice, facts));
    }
    let Some(state) = crate::chapter_analysis::analysis_state(db, project_id, chapter_id).await?
    else {
        return Ok(Outcome::Blocked(vec![ChapterAudioBlocker {
            kind: ChapterAudioBlockerKind::NoAnalysis,
            count: 1,
            line: 0,
            range: None,
            segment_id: None,
            group_id: None,
            character_id: None,
            character_name: None,
            detail: None,
        }]));
    };
    let mut version =
        crate::chapter_analysis::analysis_version(db, project_id, &state.current_version_id)
            .await?;
    if version.dependencies.source != binding {
        return Ok(Outcome::Blocked(vec![ChapterAudioBlocker {
            kind: ChapterAudioBlockerKind::AnalysisInvalid,
            count: 1,
            line: 0,
            range: None,
            segment_id: None,
            group_id: None,
            character_id: None,
            character_name: None,
            detail: Some("分析版本基于较早的章节范围，请重新分析".into()),
        }]));
    }
    let characters = crate::chapter_analysis::analysis_characters(db, project_id).await?;
    if validate_analysis(&version, &text, &characters).is_err() {
        return Ok(Outcome::Blocked(vec![ChapterAudioBlocker {
            kind: ChapterAudioBlockerKind::AnalysisInvalid,
            count: 1,
            line: 0,
            range: None,
            segment_id: None,
            group_id: None,
            character_id: None,
            character_name: None,
            detail: Some("分析版本未通过覆盖完整性校验".into()),
        }]));
    }
    let mut bindings = crate::voice_binding::project_bindings(db, project_id).await?;
    if let ChapterAudioInput::Listening { narrator, .. } = input {
        if let Some(preferred) = narrator {
            bindings.retain(|binding| !binding.superseded_by_book_narrator(&preferred));
        }
        for segment in &mut version.segments {
            if listening_fallback(segment, &text) {
                segment.attribution = Attribution::Narrator;
            }
        }
    }
    let targets: BTreeSet<_> = version
        .segments
        .iter()
        .filter_map(|segment| match &segment.attribution {
            Attribution::Narrator => Some(None),
            Attribution::Resolved { character_id } => Some(Some(character_id.as_str())),
            _ => None,
        })
        .collect();
    let group_settings = group_voices::read(db, &binding).await?;
    let narrator_voice = narrator_binding(&bindings);
    let mut voices: Vec<_> = bindings
        .iter()
        .filter(|binding| targets.contains(&binding.target.character_id()))
        .filter_map(|binding| binding.voice.as_ref())
        .collect();
    voices.extend(version.segments.iter().filter_map(|segment| {
        match &segment.attribution {
            Attribution::Group { group, .. } => {
                group_voices::effective(
                    &group_settings,
                    &group.id,
                    Some(&segment.range),
                    narrator_voice,
                )
                .0
            }
            _ => None,
        }
    }));
    let facts = model_facts(engine, voices, select).await?;
    Ok(assemble_multirole(
        &text,
        &binding,
        &version.id,
        &version.segments,
        Casting {
            characters: &characters,
            bindings: &bindings,
            group_settings: &group_settings,
        },
        facts,
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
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

    pub(super) fn config(&self, unit: &PlannedUnit) -> UnitConfig {
        unit.config.clone().unwrap_or_else(|| UnitConfig {
            backend: self.backend.clone(),
            model: self.model.clone(),
            device: self.device,
            text_semantics: self.text_semantics.clone(),
        })
    }

    pub(super) fn update_summary_config(&mut self) {
        if let Some(config) = self.units.iter().find_map(|unit| unit.config.as_ref()) {
            self.device = config.device;
        }
    }

    pub(crate) fn mode(&self) -> ChapterAudioMode {
        if self.version_id.is_some() {
            ChapterAudioMode::MultiRole
        } else {
            ChapterAudioMode::Narrator
        }
    }

    pub(super) fn models(&self) -> Vec<ChapterAudioModel> {
        let mut seen = HashSet::new();
        self.units
            .iter()
            .filter(|unit| !unit.empty)
            .map(|unit| self.config(unit).model_view())
            .filter(|model| seen.insert(model.clone()))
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
mod tests {
    //! 纯核心测试：切分覆盖、归属解析、阻塞聚合与单元映射。
    use super::*;
    use crate::voice_binding::VoiceRef;
    use serde_json::json;

    fn assemble(
        text: &str,
        version_id: &str,
        segments: &[Segment],
        characters: &[Character],
        bindings: &[BindingView],
        facts: impl Fn(&str, &str) -> Option<ModelFacts>,
    ) -> Outcome {
        let source = crate::chapter_analysis::SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "source".into(),
            sha256: "sha".into(),
            start: 0,
            end: text.len() as u32,
        };
        assemble_multirole(
            text,
            &source,
            version_id,
            segments,
            Casting {
                characters,
                bindings,
                group_settings: &[],
            },
            facts,
        )
    }

    fn segment(id: &str, start: usize, end: usize, attribution: Attribution) -> Segment {
        serde_json::from_value(json!({
            "id": id,
            "range": {"start": start, "end": end},
            "kind": "narration",
            "attribution": attribution,
            "review": "confirmed",
            "evidence": [],
            "reason": "test"
        }))
        .unwrap()
    }

    fn character(id: &str, name: &str) -> Character {
        serde_json::from_value(json!({
            "id": id,
            "projectId": "p",
            "displayName": name,
            "status": "confirmed",
            "revision": 1,
            "origin": {
                "projectId": "p", "chapterId": "c", "sourceId": "s",
                "sha256": "x", "start": 0, "end": 10
            },
            "evidence": []
        }))
        .unwrap()
    }

    fn binding(target: BindingTarget, voice: Option<VoiceRef>) -> BindingView {
        BindingView {
            binding_id: format!("b-{}", target.storage_key()),
            target,
            revision: 1,
            voice,
            origin: None,
            updated_at: "1".into(),
        }
    }

    fn role(id: &str) -> BindingTarget {
        BindingTarget::Character {
            character_id: id.into(),
        }
    }

    fn preset(backend: &str, model: &str, voice: &str) -> VoiceRef {
        VoiceRef::Preset {
            backend: backend.into(),
            model: model.into(),
            voice: voice.into(),
        }
    }

    fn kokoro(voices: &'static [&'static str]) -> impl Fn(&str, &str) -> Option<ModelFacts> {
        move |backend, model| {
            (backend == "kokoro" && model == "1.1-zh-g2pw").then(|| ModelFacts {
                text_semantics: "test-model:test-text".into(),
                ready: true,
                preset: true,
                device: Ok(SynthesisDevice::Cpu),
                voices: voices.iter().map(|v| v.to_string()).collect(),
                state: "Ready".into(),
            })
        }
    }

    fn blocked(outcome: Outcome) -> Vec<ChapterAudioBlocker> {
        match outcome {
            Outcome::Blocked(blockers) => blockers,
            Outcome::Ready(_) => panic!("expected blockers"),
        }
    }

    fn ready(outcome: Outcome) -> Plan {
        match outcome {
            Outcome::Ready(plan) => plan,
            Outcome::Blocked(blockers) => panic!("unexpected blockers: {blockers:?}"),
        }
    }

    fn whole(text: &str) -> ByteRange {
        ByteRange {
            start: 0,
            end: text.len() as u32,
        }
    }

    fn assert_partition(text: &str, range: &ByteRange, units: &[ByteRange]) {
        assert_eq!(units.first().unwrap().start, range.start);
        assert_eq!(units.last().unwrap().end, range.end);
        for pair in units.windows(2) {
            assert_eq!(pair[0].end, pair[1].start, "no gaps or overlaps");
        }
        for unit in units {
            let slice = &text[unit.start as usize..unit.end as usize];
            assert!(slice.chars().count() <= MAX_UNIT_CHARS, "{slice:?}");
        }
    }

    #[test]
    fn split_counts_characters_already_scanned_after_early_sentence_boundary() {
        for boundary in [1, 2, 30, 119] {
            let text = format!("{}。{}", "字".repeat(boundary - 1), "字".repeat(260));
            let range = whole(&text);
            assert_partition(&text, &range, &split_range(&text, range.clone()));
        }
    }

    #[test]
    fn split_prefers_sentence_bounds_and_covers_exactly() {
        let text = "他走了很远。".repeat(60);
        let range = whole(&text);
        let units = split_range(&text, range.clone());
        assert!(units.len() > 1);
        assert_partition(&text, &range, &units);
        for unit in &units {
            assert!(text[unit.start as usize..unit.end as usize].ends_with('。'));
        }
    }

    #[test]
    fn split_keeps_closing_quotes_with_their_sentence() {
        let text = format!("{}“好。”他说。", "字".repeat(MAX_UNIT_CHARS - 4));
        let units = split_range(&text, whole(&text));
        assert_partition(&text, &whole(&text), &units);
        let first = &text[units[0].start as usize..units[0].end as usize];
        assert!(first.ends_with("“好。”"), "closing quote stays: {first:?}");
    }

    #[test]
    fn split_hard_cuts_without_punctuation_and_merges_trailing_space() {
        let text = format!("{} \n\n", "字".repeat(300));
        let range = whole(&text);
        let units = split_range(&text, range.clone());
        assert_eq!(units.len(), 3);
        assert_partition(&text, &range, &units);
        assert_eq!(units.last().unwrap().end, range.end);
        for unit in &units {
            assert!(
                !text[unit.start as usize..unit.end as usize]
                    .trim()
                    .is_empty()
            );
        }
    }

    #[test]
    fn split_keeps_words_and_numbers_intact_at_the_limit() {
        for expression in [
            "hello-world",
            "don't",
            "S600",
            "12.5%",
            "２０２６/１２/０１",
        ] {
            for prefix in 110..120 {
                let text = format!("{}{expression}结尾", "字".repeat(prefix));
                let units = split_range(&text, whole(&text));
                assert_partition(&text, &whole(&text), &units);
                assert!(
                    units.iter().any(|unit| {
                        text[unit.start as usize..unit.end as usize].contains(expression)
                    }),
                    "expression split: {expression}"
                );
            }
        }
        let text = format!("{}结束", "a".repeat(MAX_UNIT_CHARS + 1));
        let units = split_range(&text, whole(&text));
        assert_eq!(
            &text[units[0].start as usize..units[0].end as usize],
            "a".repeat(MAX_UNIT_CHARS + 1)
        );
    }

    #[test]
    fn split_whitespace_segment_stays_a_single_covering_unit() {
        let text = "前文。\n\n \n后文。";
        let range = ByteRange {
            start: "前文。".len() as u32,
            end: "前文。\n\n \n".len() as u32,
        };
        assert_eq!(split_range(text, range.clone()), vec![range]);
    }

    #[test]
    fn split_never_panics_on_ranges_off_character_boundaries() {
        // 分析校验在上游拒绝此类范围；切分自身只需保持覆盖、不切坏 UTF-8。
        let text = "汉字汉字";
        let misaligned = ByteRange { start: 1, end: 7 };
        assert_eq!(split_range(text, misaligned.clone()), vec![misaligned]);
        let beyond = ByteRange { start: 0, end: 99 };
        assert_eq!(split_range(text, beyond.clone()), vec![beyond]);
    }

    #[test]
    fn assemble_builds_units_with_voices_in_source_order() {
        let narration = "夜色沉了下来。\n";
        let text = format!("{narration}“明天再走吧。”");
        let segments = vec![
            segment("s1", 0, narration.len(), Attribution::Narrator),
            segment(
                "s2",
                narration.len(),
                text.len(),
                Attribution::Resolved {
                    character_id: "c1".into(),
                },
            ),
        ];
        let bindings = vec![
            binding(
                BindingTarget::Narrator,
                Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
            ),
            binding(role("c1"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
        ];
        let plan = ready(assemble(
            &text,
            "v1",
            &segments,
            &[character("c1", "林川")],
            &bindings,
            kokoro(&["zf_001", "zm_008"]),
        ));
        assert_eq!(
            (plan.backend.as_str(), plan.model.as_str()),
            ("kokoro", "1.1-zh-g2pw")
        );
        assert_eq!(plan.version_id.as_deref(), Some("v1"));
        assert_eq!(plan.text_semantics, "test-model:test-text");
        let voices: Vec<_> = plan.units.iter().map(|u| u.voice.as_str()).collect();
        assert_eq!(voices, ["zf_001", "zm_008"]);
        assert!(plan.units.iter().all(|u| !u.empty));
        let summary = plan.summary();
        assert_eq!(
            (
                summary.unit_count,
                summary.narration_units,
                summary.character_count
            ),
            (2, 1, 1)
        );
    }

    #[test]
    fn assemble_reports_unknown_and_ambiguous_with_first_location() {
        let lines = ["一句话。\n", "又一句。\n", "第三句。"];
        let text = lines.concat();
        let (a, b) = (lines[0].len(), lines[0].len() + lines[1].len());
        let segments = vec![
            segment("s1", 0, a, Attribution::Unknown),
            segment("s2", a, b, Attribution::Unknown),
            segment(
                "s3",
                b,
                text.len(),
                Attribution::Ambiguous {
                    character_ids: vec!["c1".into(), "c2".into()],
                },
            ),
        ];
        let blockers = blocked(assemble(
            &text,
            "v1",
            &segments,
            &[character("c1", "甲"), character("c2", "乙")],
            &[],
            kokoro(&["zf_001"]),
        ));
        assert_eq!(blockers.len(), 2, "{blockers:?}");
        let unknown = &blockers[0];
        assert_eq!(unknown.kind, ChapterAudioBlockerKind::UnknownAttribution);
        assert_eq!((unknown.count, unknown.line), (2, 0));
        assert_eq!(unknown.segment_id.as_deref(), Some("s1"));
        let ambiguous = &blockers[1];
        assert_eq!(
            ambiguous.kind,
            ChapterAudioBlockerKind::AmbiguousAttribution
        );
        assert_eq!((ambiguous.count, ambiguous.line), (1, 2));
    }

    fn three_speakers() -> (String, Vec<Segment>, Vec<Character>) {
        let lines = ["甲说话。\n", "旁白。\n", "乙说话。"];
        let text = lines.concat();
        let (a, b) = (lines[0].len(), lines[0].len() + lines[1].len());
        let segments = vec![
            segment(
                "s1",
                0,
                a,
                Attribution::Resolved {
                    character_id: "c1".into(),
                },
            ),
            segment("s2", a, b, Attribution::Narrator),
            segment(
                "s3",
                b,
                text.len(),
                Attribution::Resolved {
                    character_id: "c2".into(),
                },
            ),
        ];
        (
            text,
            segments,
            vec![character("c1", "甲"), character("c2", "乙")],
        )
    }

    #[test]
    fn assemble_blocks_missing_and_unbound_targets_without_fallback() {
        let (text, segments, characters) = three_speakers();
        let bindings = vec![
            binding(
                BindingTarget::Narrator,
                Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
            ),
            binding(role("c2"), None),
        ];
        let blockers = blocked(assemble(
            &text,
            "v1",
            &segments,
            &characters,
            &bindings,
            kokoro(&["zf_001"]),
        ));
        assert_eq!(blockers.len(), 2, "{blockers:?}");
        assert!(
            blockers
                .iter()
                .all(|b| b.kind == ChapterAudioBlockerKind::MissingBinding)
        );
        let names: Vec<_> = blockers
            .iter()
            .map(|b| b.character_name.as_deref().unwrap())
            .collect();
        assert_eq!(names, ["甲", "乙"]);
        assert_eq!(blockers[1].line, 2, "locates the unbound character's line");
    }

    #[test]
    fn assemble_blocks_library_voices_and_checks_each_preset_model() {
        let (text, segments, characters) = three_speakers();
        let narrator = binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        );
        let library = vec![
            narrator.clone(),
            binding(
                role("c1"),
                Some(VoiceRef::Library {
                    id: "voice-a".into(),
                }),
            ),
            binding(role("c2"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
        ];
        let blockers = blocked(assemble(
            &text,
            "v1",
            &segments,
            &characters,
            &library,
            kokoro(&["zf_001", "zm_008"]),
        ));
        assert_eq!(blockers.len(), 1);
        assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::VoiceNotPreset);
        assert_eq!(blockers[0].detail.as_deref(), Some("voice-a"));
        assert_eq!(blockers[0].character_name.as_deref(), Some("甲"));

        let mixed = vec![
            narrator,
            binding(role("c1"), Some(preset("kokoro", "1.1-zh-g2pw", "zm_008"))),
            binding(role("c2"), Some(preset("moss", "nano-candle", "Weiguo"))),
        ];
        let blockers = blocked(assemble(
            &text,
            "v1",
            &segments,
            &characters,
            &mixed,
            kokoro(&["zf_001", "zm_008"]),
        ));
        assert_eq!(blockers.len(), 1);
        assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
        assert_eq!(blockers[0].detail.as_deref(), Some("moss/nano-candle"));
        assert_eq!(blockers[0].character_id.as_deref(), Some("c2"));

        for (backend, model) in [("moss", "nano-candle"), ("kokoro", "1.1-zh")] {
            let mut mixed = mixed.clone();
            mixed[2].voice = Some(preset(backend, model, "Weiguo"));
            let assemble_devices = |device| {
                assemble(&text, "v1", &segments, &characters, &mixed, |b, m| {
                    if (b, m) == (backend, model) {
                        kokoro(&["Weiguo"])("kokoro", "1.1-zh-g2pw")
                            .map(|facts| ModelFacts { device, ..facts })
                    } else {
                        kokoro(&["zf_001", "zm_008"])(b, m)
                    }
                })
            };
            let plan = ready(assemble_devices(Ok(SynthesisDevice::Metal)));
            assert_eq!(plan.models().len(), 2);
            assert!(
                plan.units
                    .iter()
                    .any(|unit| { unit.voice == "Weiguo" && plan.config(unit).model == model })
            );
            let blockers = blocked(assemble_devices(Err(
                ChapterAudioBlockerKind::MetalUnavailable,
            )));
            assert_eq!(blockers.len(), 1);
            assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::MetalUnavailable);
            assert_eq!(blockers[0].character_id.as_deref(), Some("c2"));
        }
    }

    #[test]
    fn assemble_blocks_unready_resources_and_missing_catalog_voices() {
        let text = "旁白一句。";
        let segments = vec![segment("s1", 0, text.len(), Attribution::Narrator)];
        let bindings = vec![binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        )];

        let not_ready = |_: &str, _: &str| {
            Some(ModelFacts {
                text_semantics: "test-model:test-text".into(),
                ready: false,
                preset: true,
                device: Ok(SynthesisDevice::Cpu),
                voices: vec!["zf_001".into()],
                state: "Missing".into(),
            })
        };
        let blockers = blocked(assemble(text, "v1", &segments, &[], &bindings, not_ready));
        assert_eq!(blockers[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
        assert!(blockers[0].detail.as_deref().unwrap().contains("Missing"));

        let unknown = blocked(assemble(text, "v1", &segments, &[], &bindings, |_, _| None));
        assert_eq!(unknown[0].kind, ChapterAudioBlockerKind::ResourceNotReady);
        assert_eq!(unknown[0].detail.as_deref(), Some("kokoro/1.1-zh-g2pw"));

        let missing = blocked(assemble(
            text,
            "v1",
            &segments,
            &[],
            &bindings,
            kokoro(&["zm_008"]),
        ));
        assert_eq!(missing[0].kind, ChapterAudioBlockerKind::VoiceMissing);
        assert_eq!(
            missing[0].detail.as_deref(),
            Some("kokoro/1.1-zh-g2pw/zf_001")
        );
    }

    #[test]
    fn assemble_splits_long_segments_into_contiguous_units() {
        let text = "他走了很远。".repeat(40);
        let segments = vec![segment("s1", 0, text.len(), Attribution::Narrator)];
        let bindings = vec![binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "zf_001")),
        )];
        let plan = ready(assemble(
            &text,
            "v1",
            &segments,
            &[],
            &bindings,
            kokoro(&["zf_001"]),
        ));
        assert!(plan.units.len() > 1);
        let ranges: Vec<_> = plan.units.iter().map(|u| u.range.clone()).collect();
        assert_partition(&text, &whole(&text), &ranges);
        assert!(plan.units.iter().all(|u| u.segment_id == "s1"));
    }

    #[test]
    fn split_keeps_numeric_percent_together_at_the_unit_limit() {
        for percent in ["50%", "50％", "５０％", "12.5％", "-0.5％"] {
            for prefix in 112..=MAX_UNIT_CHARS {
                let text = format!("{}{}的力道。", "甲".repeat(prefix), percent);
                let units = split_range(&text, whole(&text));
                let slices: Vec<_> = units
                    .iter()
                    .map(|r| &text[r.start as usize..r.end as usize])
                    .collect();
                assert_eq!(slices.concat(), text);
                assert!(
                    slices.iter().any(|slice| slice.contains(percent)),
                    "{percent} was split: {slices:?}"
                );
            }
        }
    }

    #[test]
    fn narrator_plan_covers_the_chapter_without_an_analysis_version() {
        let text = format!(
            "前章\n『对白』don't read this as a different voice.\n{}\n结尾。\n下章",
            "雨落。".repeat(160)
        );
        let source = crate::chapter_analysis::SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "s".into(),
            sha256: "source-hash".into(),
            start: "前章\n".len() as u32,
            end: (text.len() - "下章".len()) as u32,
        };
        let plan = ready(assemble_narrator(
            &text,
            &source,
            Some(preset("kokoro", "1.1-zh-g2pw", "a")),
            kokoro(&["a"]),
        ));
        assert_eq!(plan.mode(), ChapterAudioMode::Narrator);
        assert!(plan.version_id.is_none());
        assert_eq!(plan.source_sha256, source.sha256);
        assert_partition(
            &text,
            &ByteRange {
                start: source.start,
                end: source.end,
            },
            &plan
                .units
                .iter()
                .map(|unit| unit.range.clone())
                .collect::<Vec<_>>(),
        );
        assert!(
            plan.units
                .iter()
                .all(|unit| unit.target == BindingTarget::Narrator.into() && unit.voice == "a")
        );
        assert_eq!(
            blocked(assemble_narrator(&text, &source, None, kokoro(&["a"])))[0].kind,
            ChapterAudioBlockerKind::MissingBinding,
        );
        assert_eq!(
            blocked(assemble_narrator(
                &text,
                &source,
                Some(preset("kokoro", "1.1-zh-g2pw", "missing")),
                kokoro(&["a"]),
            ))[0]
                .kind,
            ChapterAudioBlockerKind::VoiceMissing,
        );
    }

    #[test]
    fn group_voice_selection_is_independent_of_voice_mode_and_unknown_attribution() {
        let text = "好！先走。等等。谁？哪位？";
        let group = crate::chapter_analysis::Attribution::Group {
            group: serde_json::from_value(json!({
                "id": "group-one", "name": "少年", "anchor": {"start": 0, "end": "好！".len()}
            }))
            .unwrap(),
            mode: GroupSpeechMode::Chorus,
        };
        let Attribution::Group {
            group: group_info, ..
        } = &group
        else {
            unreachable!()
        };
        let anonymous = Attribution::Group {
            group: group_info.clone(),
            mode: GroupSpeechMode::Anonymous,
        };
        let mut start = 0;
        let segments = [
            ("好！", group.clone()),
            ("先走。", anonymous.clone()),
            ("等等。", anonymous),
            ("谁？", Attribution::Unknown),
            (
                "哪位？",
                Attribution::Ambiguous {
                    character_ids: vec!["a".into(), "b".into()],
                },
            ),
        ]
        .into_iter()
        .enumerate()
        .map(|(index, (line, attribution))| {
            let end = start + line.len();
            let result = segment(&format!("s{index}"), start, end, attribution);
            start = end;
            result
        })
        .collect::<Vec<_>>();
        let source = |text: &str| crate::chapter_analysis::SourceBinding {
            project_id: "p".into(),
            chapter_id: "c".into(),
            source_id: "s".into(),
            sha256: "sha".into(),
            start: 0,
            end: text.len() as u32,
        };
        let settings = [
            GroupVoiceSetting {
                group_id: group_info.id.clone(),
                range: None,
                voice: preset("kokoro", "1.1-zh-g2pw", "a"),
            },
            GroupVoiceSetting {
                group_id: group_info.id.clone(),
                range: Some(segments[2].range.clone()),
                voice: preset("kokoro", "1.1-zh-g2pw", "b"),
            },
        ];
        let assemble_with = |text: &str,
                             segments: &[Segment],
                             settings: &[GroupVoiceSetting],
                             bindings: &[BindingView]| {
            assemble_multirole(
                text,
                &source(text),
                "v",
                segments,
                Casting {
                    characters: &[],
                    bindings,
                    group_settings: settings,
                },
                kokoro(&["a", "b"]),
            )
        };
        let assemble = |text: &str, segments: &[Segment], settings: &[GroupVoiceSetting]| {
            assemble_with(text, segments, settings, &[])
        };
        let issues = blocked(assemble(text, &segments, &settings));
        assert_eq!(
            issues
                .iter()
                .map(|issue| (issue.kind, issue.count))
                .collect::<Vec<_>>(),
            vec![
                (ChapterAudioBlockerKind::UnknownAttribution, 1),
                (ChapterAudioBlockerKind::AmbiguousAttribution, 1),
            ]
        );
        assert_eq!(
            casting_targets(&segments[..3], &[], text),
            [BindingTarget::Narrator]
        );
        assert!(casting_targets(&segments[..3], &settings, text).is_empty());
        let prefix = &text[..segments[2].range.end as usize];
        let plan = ready(assemble(prefix, &segments[..3], &settings));
        assert_eq!(
            plan.units
                .iter()
                .map(|unit| (unit.target.columns().0, unit.voice.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("group_chorus", "a"),
                ("group_anonymous", "a"),
                ("group_anonymous", "b")
            ]
        );
        let cleared = ready(assemble(prefix, &segments[..3], &settings[..1]));
        assert!(cleared.units.iter().all(|unit| unit.voice == "a"));
        let unavailable = blocked(assemble(prefix, &segments[..3], &settings[1..]));
        assert!(unavailable.iter().all(|issue| {
            issue.kind == ChapterAudioBlockerKind::MissingBinding
                && issue.group_id.as_deref() == Some("group-one")
        }));
        assert_eq!(unavailable.iter().map(|issue| issue.count).sum::<u32>(), 2);
        let overrides = segments[..3]
            .iter()
            .map(|segment| GroupVoiceSetting {
                group_id: group_info.id.clone(),
                range: Some(segment.range.clone()),
                voice: preset("kokoro", "1.1-zh-g2pw", "b"),
            })
            .collect::<Vec<_>>();
        let override_only = ready(assemble(prefix, &segments[..3], &overrides));
        assert!(override_only.units.iter().all(|unit| unit.voice == "b"));

        let narrator = [binding(
            BindingTarget::Narrator,
            Some(preset("kokoro", "1.1-zh-g2pw", "a")),
        )];
        let inherited = ready(assemble_with(
            prefix,
            &segments[..3],
            &settings[1..],
            &narrator,
        ));
        assert_eq!(
            inherited
                .units
                .iter()
                .map(|unit| (unit.target.columns().0, unit.voice.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("group_chorus", "a"),
                ("group_anonymous", "a"),
                ("group_anonymous", "b")
            ]
        );
        let explicitly_unavailable = [GroupVoiceSetting {
            group_id: group_info.id.clone(),
            range: None,
            voice: preset("kokoro", "1.1-zh-g2pw", "missing"),
        }];
        assert!(
            blocked(assemble_with(
                prefix,
                &segments[..3],
                &explicitly_unavailable,
                &narrator
            ))
            .iter()
            .all(|issue| issue.kind == ChapterAudioBlockerKind::VoiceMissing)
        );
        let pending = blocked(assemble_with(text, &segments, &[], &narrator));
        assert_eq!(
            pending.iter().map(|issue| issue.kind).collect::<Vec<_>>(),
            vec![
                ChapterAudioBlockerKind::UnknownAttribution,
                ChapterAudioBlockerKind::AmbiguousAttribution
            ]
        );
    }

    #[test]
    fn chapter_device_respects_capability_and_explicit_overrides() {
        use crate::engine::InferenceDevice::{Cpu, Metal};
        use ChapterAudioDeviceChoice as Choice;
        use SynthesisDevice as D;
        assert_eq!(D::select(None, &[Cpu, Metal], false), Ok(D::Metal));
        assert_eq!(D::select(None, &[Cpu], true), Ok(D::Cuda));
        assert_eq!(D::select(None, &[Cpu], false), Ok(D::Cpu));
        assert_eq!(
            D::select(Some(Choice::Cpu), &[Cpu, Metal], true),
            Ok(D::Cpu)
        );
        assert!(D::select(Some(Choice::Metal), &[Cpu], false).is_err());
        assert!(D::select(Some(Choice::Cpu), &[Metal], false).is_err());
        assert!(D::select(None, &[], false).is_err());
    }
}
