//! Resolve bindings, source and local model resources before assembling a plan.
use super::*;
use crate::chapter_analysis::{AnalysisError, validate_analysis};
use crate::chapter_audio::style;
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
pub(super) async fn model_facts<F>(
    engine: &crate::engine::EngineState,
    voices: Vec<&VoiceRef>,
    style_start: Option<u32>,
    select: F,
) -> Result<impl Fn(&str, &str) -> Option<ModelFacts> + Send + 'static + use<F>, ChapterAudioError>
where
    F: Fn(&crate::engine::ModelEntry, &str) -> Result<InferenceDevice, ChapterAudioBlockerKind>,
{
    let requested: BTreeSet<_> = voices
        .into_iter()
        .filter_map(|voice| match voice {
            VoiceRef::Preset { backend, model, .. } => Some((backend.as_str(), model.as_str())),
            VoiceRef::Library { .. } => None,
        })
        .collect();
    let registry = engine
        .registry()
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    let entries =
        crate::engine::catalog::scan_matching_models(engine, &registry, |backend, model, _| {
            requested.contains(&(backend, model))
        })
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)?;
    // Probe the classifier once, only when an eligible preset needs it.
    let available = std::cell::LazyCell::new(|| {
        crate::engine::emotion_available(registry.downloads().cache_dir())
    });
    let entries: Vec<_> = entries
        .into_iter()
        .filter_map(|entry| {
            let text_semantics =
                crate::engine::catalog::text_revision(&registry, &entry.backend, &entry.model)?;
            let supports_style = entry.capabilities.narration_style;
            let facts = ModelFacts {
                device: select(&entry, &text_semantics),
                text_semantics,
                ready: entry.resource == crate::engine::ResourceState::Ready,
                preset: entry.capabilities.preset,
                supports_style,
                style: style_start
                    .filter(|_| supports_style && *available)
                    .map_or(NarrationStyle::Off {}, NarrationStyle::pending),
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

pub(super) fn casting_targets(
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
                _ if segment.uses_narrator_fallback(text) => BindingTarget::Narrator,
                _ => return None,
            };
            seen.insert(target.clone()).then_some(target)
        })
        .collect()
}

pub(in crate::chapter_audio) async fn casting_scope(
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

pub(crate) struct Request<'a> {
    pub project_id: &'a str,
    pub chapter_id: &'a str,
    pub input: ChapterAudioInput,
    pub use_wetts: bool,
    pub auto_style: bool,
}

/// 装配：采用分析 + 不可变来源 + 绑定 + 引擎目录 → 阻塞或计划。
/// 在 blocking 上下文调用（读来源文件与磁盘盘点）。
pub(crate) async fn build(
    db: &impl ConnectionTrait,
    root: &Path,
    engine: &crate::engine::EngineState,
    request: Request<'_>,
    select: impl Fn(
        &crate::engine::ModelEntry,
        crate::tts_routing::Language,
        &str,
    ) -> Result<InferenceDevice, ChapterAudioBlockerKind>,
) -> Result<Outcome, ChapterAudioError> {
    let Request {
        project_id,
        chapter_id,
        input,
        auto_style,
        use_wetts,
    } = request;
    let binding = crate::chapter_analysis::analysis_binding(db, project_id, chapter_id).await?;
    let text = crate::chapter_analysis::read_analysis_text(root, &binding)?;
    let overrides: BTreeMap<ByteRange, style::NarrationCue> =
        crate::chapter_analysis::narration_style_overrides(db, &binding)
            .await?
            .into_iter()
            .map(|entry| (entry.range, entry.cue))
            .collect();
    let chapter = text
        .get(binding.start as usize..binding.end as usize)
        .filter(|chapter| !chapter.is_empty())
        .ok_or(ChapterAudioError::InvalidData)?;

    let cache = use_wetts.then(|| {
        engine
            .download_config()
            .map(|c| c.cache_dir)
            .unwrap_or_default()
    });
    let library_root = engine.voice_library_root();
    let style_start = auto_style.then_some(binding.start);
    let language = crate::tts_routing::Language::of(chapter);
    let select =
        |entry: &crate::engine::ModelEntry, revision: &str| select(entry, language, revision);
    // Check the exact binding used by the plan, not an earlier read in the worker.
    // The writer rechecks this binding revision before dispatch.
    let check_narrator = |live: Option<&BindingView>| {
        if let ChapterAudioInput::Listening {
            narrator,
            route: Some(route),
            ..
        } = &input
            && !live.is_some_and(|b| b.voice == *narrator && b.clone_route.as_ref() == Some(route))
        {
            return Err(ChapterAudioError::NarratorChanged);
        }
        Ok(())
    };
    if let ChapterAudioInput::Narrator { voice, .. }
    | ChapterAudioInput::Listening {
        mode: ChapterAudioMode::Narrator,
        narrator: voice,
        ..
    } = &input
    {
        let voice = voice.clone();
        let facts = model_facts(engine, voice.iter().collect(), style_start, &select).await?;
        let choices = if matches!(voice, Some(VoiceRef::Library { .. })) {
            let narrator = crate::voice_binding::narrator_binding(db, project_id).await?;
            check_narrator(narrator.as_ref())?;
            library::resolve(
                engine,
                narrator.as_slice(),
                &HashSet::from([BindingTarget::Narrator]),
                |_, e, r| select(e, r),
            )
            .await?
        } else {
            library::Choices::new()
        };
        return tokio::task::spawn_blocking(move || {
            let outcome = assemble_narrator(
                &text,
                &binding,
                voice,
                facts,
                PlanOptions {
                    cache: cache.as_deref(),
                    choices: &choices,
                    overrides: &overrides,
                    auto_style,
                },
            );
            library::preflight(outcome, &library_root, &[])
        })
        .await
        .map_err(|_| ChapterAudioError::ReadFailed);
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
    check_narrator(
        bindings
            .iter()
            .find(|b| b.target == BindingTarget::Narrator),
    )?;
    if let ChapterAudioInput::Listening { narrator, .. } = input {
        if let Some(preferred) = narrator {
            bindings.retain(|binding| !binding.superseded_by_book_narrator(&preferred));
        }
        for segment in &mut version.segments {
            if segment.uses_narrator_fallback(&text) {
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
    let used = casting_targets(&version.segments, &group_settings, &text)
        .into_iter()
        .collect();
    let choices = library::resolve(engine, &bindings, &used, |_, e, r| select(e, r)).await?;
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
    let multirole_style_start = style_start.filter(|_| version.format_version < 4);
    let facts = model_facts(engine, voices, multirole_style_start, select).await?;
    tokio::task::spawn_blocking(move || {
        let outcome = assemble_multirole(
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
            PlanOptions {
                cache: cache.as_deref(),
                choices: &choices,
                overrides: &overrides,
                auto_style,
            },
        );
        library::preflight(outcome, &library_root, &characters)
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)
}
