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

    pub(super) fn current(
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
        if units.is_empty()
            || !slice[unit_start..].trim().is_empty()
            || slice[units.last().expect("non-empty").0..].chars().count() > MAX_UNIT_CHARS
        {
            units.push((unit_start, slice.len()));
        } else {
            // 末尾空白并入上一单元，保持分区精确且不产生空白单元。
            units.last_mut().expect("units checked non-empty").1 = slice.len();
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
            _ => unreachable!("resolved targets handled above"),
        }
    }

    for (occ, kind) in [
        (unknown, ChapterAudioBlockerKind::UnknownAttribution),
        (unassigned, ChapterAudioBlockerKind::UnassignedAttribution),
        (ambiguous, ChapterAudioBlockerKind::AmbiguousAttribution),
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

#[cfg(test)]
mod tests;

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
    F: Fn(&crate::engine::ModelEntry) -> Result<SynthesisDevice, ChapterAudioBlockerKind>,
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
        .map(|entry| {
            let device = select(&entry);
            (entry, device)
        })
        .collect();
    Ok(move |backend: &str, model: &str| -> Option<ModelFacts> {
        let (entry, device) = entries
            .iter()
            .find(|(e, _)| e.backend == backend && e.model == model)?;
        let text_semantics = UnitConfig::current(&registry, backend, model)?;
        Some(ModelFacts {
            text_semantics,
            ready: matches!(entry.resource, crate::engine::ResourceState::Ready),
            preset: entry.capabilities.preset,
            device: *device,
            voices: entry.voice_catalog.iter().map(|v| v.id.clone()).collect(),
            state: resource_state_label(&entry.resource),
        })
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
    select: impl Fn(&crate::engine::ModelEntry) -> Result<SynthesisDevice, ChapterAudioBlockerKind>,
) -> Result<Outcome, ChapterAudioError> {
    let binding = crate::chapter_analysis::analysis_binding(db, project_id, chapter_id).await?;
    let text = crate::chapter_analysis::read_analysis_text(root, &binding)?;
    if binding.start >= binding.end
        || text
            .get(binding.start as usize..binding.end as usize)
            .is_none()
    {
        return Err(ChapterAudioError::InvalidData);
    }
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
            if matches!(
                segment.attribution,
                Attribution::Unknown | Attribution::Ambiguous { .. } | Attribution::Unassigned
            ) && text[segment.range.start as usize..segment.range.end as usize]
                .chars()
                .any(|ch| !ch.is_whitespace())
            {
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
