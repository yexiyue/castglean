//! Apply controlled narration style overrides and trigger automatic partial redo when adopted audio exists.
use super::{
    admission::{self, PlanPolicy},
    arrangement, db, plan, reuse, sources,
    store::{self, ChapterAudioState},
    style::{self, NarrationCue},
    types::*,
};
use crate::chapter_analysis::{ByteRange, NarrationStyleOverride, SourceBinding};
use crate::database::entity::chapter_audio_run;
use sea_orm::DatabaseConnection;
use serde::Serialize;
use std::{collections::BTreeSet, path::Path};
use tauri::Manager;
use tauri_specta::Event;

#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChapterNarrationStyleChanged {
    pub project_id: String,
    pub chapter_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum StyleRedoOutcome {
    Started,
    NoAdoptedAudio,
    Busy,
    NoEffect,
    Blocked,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StyleChangeReport {
    pub overrides: Vec<NarrationStyleOverride>,
    pub redo: StyleRedoOutcome,
    pub run_id: Option<String>,
    pub redo_units: u32,
    pub unsupported_voices: Vec<String>,
}

impl StyleChangeReport {
    pub(crate) fn no_redo(
        overrides: Vec<NarrationStyleOverride>,
        redo: StyleRedoOutcome,
        unsupported_voices: Vec<String>,
    ) -> Self {
        Self {
            overrides,
            redo,
            run_id: None,
            redo_units: 0,
            unsupported_voices,
        }
    }
}

pub(crate) fn active_mode(
    preferences_mode: Option<ChapterAudioMode>,
    mode_override: Option<ChapterAudioMode>,
) -> ChapterAudioMode {
    mode_override
        .or(preferences_mode)
        .unwrap_or(ChapterAudioMode::Narrator)
}

#[derive(Debug, Clone)]
pub(crate) enum StyleTargetSpec {
    SegmentId(String),
    Line(u32),
    Range(ByteRange),
}

fn line_byte_range(text: &str, source: &SourceBinding, target_line: u32) -> Option<ByteRange> {
    let (line_start, line_end) = crate::project::line_ranges(text)
        .into_iter()
        .nth(target_line as usize)?;
    let start = line_start.max(source.start);
    let end = line_end.min(source.end);
    (start < end
        && text
            .get(start as usize..end as usize)
            .is_some_and(|slice| !slice.trim().is_empty()))
    .then_some(ByteRange { start, end })
}

fn ranges_overlap(a: &ByteRange, b: &ByteRange) -> bool {
    a.start < b.end && b.start < a.end
}

/// Resolve semantic targets (`segment_id`, 0-based `line`, or exact `range`) into chapter UTF-8 byte ranges.
pub(crate) async fn resolve_targets(
    db: &DatabaseConnection,
    root: &Path,
    project_id: &str,
    chapter_id: &str,
    prefer_multirole: bool,
    specs: &[(StyleTargetSpec, Option<NarrationCue>)],
) -> Result<Vec<(ByteRange, Option<NarrationCue>)>, ChapterAudioError> {
    let source = crate::chapter_analysis::analysis_binding(db, project_id, chapter_id).await?;
    let text = crate::chapter_analysis::read_analysis_text(root, &source)?;
    let analysis_version =
        match crate::chapter_analysis::analysis_state(db, project_id, chapter_id).await? {
            Some(state) => {
                let version = crate::chapter_analysis::analysis_version(
                    db,
                    project_id,
                    &state.current_version_id,
                )
                .await?;
                (version.dependencies.source == source).then_some(version)
            }
            None => None,
        };
    let narrator_units = plan::narrator_unit_ranges(&text, &source);
    let mut resolved = Vec::new();
    for (spec, cue) in specs {
        match spec {
            StyleTargetSpec::SegmentId(id) => {
                let version = analysis_version
                    .as_ref()
                    .ok_or(ChapterAudioError::NotFound)?;
                let segment = version
                    .segments
                    .iter()
                    .find(|segment| segment.id == *id)
                    .ok_or(ChapterAudioError::NotFound)?;
                resolved.push((segment.range.clone(), *cue));
            }
            StyleTargetSpec::Range(range) => {
                resolved.push((range.clone(), *cue));
            }
            StyleTargetSpec::Line(line) => {
                let line_range =
                    line_byte_range(&text, &source, *line).ok_or(ChapterAudioError::InvalidData)?;
                let mut matched = Vec::new();
                if prefer_multirole && let Some(version) = &analysis_version {
                    for segment in &version.segments {
                        if ranges_overlap(&segment.range, &line_range)
                            && text
                                .get(segment.range.start as usize..segment.range.end as usize)
                                .is_some_and(|slice| !slice.trim().is_empty())
                        {
                            matched.push(segment.range.clone());
                        }
                    }
                }
                if matched.is_empty() {
                    for unit in &narrator_units {
                        if ranges_overlap(unit, &line_range) {
                            matched.push(unit.clone());
                        }
                    }
                }
                if matched.is_empty() {
                    matched.push(line_range);
                }
                for range in matched {
                    resolved.push((range, *cue));
                }
            }
        }
    }
    Ok(resolved)
}

pub(super) fn unsupported_voices_for_edits(
    plan: &plan::Plan,
    bindings: &[crate::voice_binding::BindingView],
    edits: &[(ByteRange, Option<NarrationCue>)],
) -> Vec<String> {
    let mut unsupported = BTreeSet::new();
    for unit in &plan.units {
        let Some(config) = &unit.config else {
            continue;
        };
        if matches!(config.style, style::NarrationStyle::Explicit { .. }) {
            continue;
        }
        // A clone applies the cue by changing references, never by sending
        // a preset instruction. Use only the binding revision in this plan.
        let versions = config.reference.as_ref().and_then(|_| {
            bindings
                .iter()
                .find(|binding| config.matches_binding(binding))?
                .clone_route
                .as_ref()?
                .versions
                .as_ref()
        });
        if edits.iter().any(|(range, cue)| {
            let Some(cue) = cue else { return false };
            ranges_overlap(&unit.range, range)
                && !versions.is_some_and(|versions| {
                    *cue == NarrationCue::Plain || versions.mappings.iter().any(|m| m.cue == *cue)
                })
        }) {
            unsupported.insert(format!(
                "{}/{} ({})",
                config.engine.backend, config.engine.model, unit.voice
            ));
        }
    }
    unsupported.into_iter().collect()
}

async fn narrator_voice_from_run(
    db: &DatabaseConnection,
    row: &chapter_audio_run::Model,
) -> Result<Option<crate::voice_binding::VoiceRef>, ChapterAudioError> {
    let rows = store::units(db, &row.id).await?;
    let start = store::chapter_start(&rows);
    let Some(unit) = rows.into_iter().find(|unit| unit.status != "empty") else {
        return Ok(None);
    };
    let Some(config) = store::unit_config(row, &unit, start) else {
        return Ok(None);
    };
    Ok(Some(config.voice_ref(&unit.voice)))
}

#[derive(Clone, Copy)]
struct ChapterTarget<'a> {
    project_id: &'a str,
    chapter_id: &'a str,
}

async fn persist_overrides(
    database: &DatabaseConnection,
    root: &Path,
    target: ChapterTarget<'_>,
    edits: &[(ByteRange, Option<NarrationCue>)],
) -> Result<Vec<NarrationStyleOverride>, ChapterAudioError> {
    let db = database.clone();
    let root = root.to_path_buf();
    let project_owned = target.project_id.to_owned();
    let chapter_owned = target.chapter_id.to_owned();
    let edits_owned = edits.to_vec();
    let (_, overrides) = tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(crate::chapter_analysis::set_narration_style_overrides(
            &db,
            &root,
            &project_owned,
            &chapter_owned,
            &edits_owned,
        ))
    })
    .await
    .map_err(|_| ChapterAudioError::WriteFailed)??;
    Ok(overrides)
}

async fn valid_adopted_run(
    database: &DatabaseConnection,
    state: &ChapterAudioState,
    target: ChapterTarget<'_>,
    mode: ChapterAudioMode,
) -> Result<Option<chapter_audio_run::Model>, ChapterAudioError> {
    let Some(row) =
        store::adopted(database, target.project_id, target.chapter_id, Some(mode)).await?
    else {
        return Ok(None);
    };
    if row.status == "succeeded"
        && store::complete(database, state, &row).await?
        && arrangement::valid(database, &row).await?
    {
        Ok(Some(row))
    } else {
        Ok(None)
    }
}

async fn build_audio_input(
    app: &tauri::AppHandle,
    database: &DatabaseConnection,
    target: ChapterTarget<'_>,
    mode: ChapterAudioMode,
    preferred_voice: Option<&crate::voice_binding::VoiceRef>,
    device: Option<ChapterAudioDeviceChoice>,
    valid_adopted: Option<&chapter_audio_run::Model>,
) -> Result<ChapterAudioInput, ChapterAudioError> {
    match mode {
        ChapterAudioMode::Narrator => {
            let voice = match preferred_voice {
                Some(voice) => Some(voice.clone()),
                None => match valid_adopted {
                    Some(row) => narrator_voice_from_run(database, row).await?,
                    None => {
                        crate::voice_binding::single_narrator(
                            app,
                            device,
                            target.project_id,
                            target.chapter_id,
                            crate::tts_routing::Purpose::Production,
                        )
                        .await?
                    }
                },
            };
            Ok(ChapterAudioInput::Narrator { voice, device })
        }
        ChapterAudioMode::MultiRole => {
            let input = ChapterAudioInput::MultiRole { device };
            Ok(if valid_adopted.is_some() {
                input.for_recording()
            } else {
                input
            })
        }
    }
}

async fn build_current_plan(
    app: &tauri::AppHandle,
    database: &DatabaseConnection,
    target: ChapterTarget<'_>,
    input: ChapterAudioInput,
) -> Result<plan::Outcome, ChapterAudioError> {
    let app = app.clone();
    let db = database.clone();
    let project_id = target.project_id.to_owned();
    let chapter_id = target.chapter_id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(admission::build_plan(
            &app,
            &db,
            &project_id,
            &chapter_id,
            input,
            PlanPolicy::Current,
        ))
    })
    .await
    .map_err(|_| ChapterAudioError::ReadFailed)?
}

/// Persist style overrides, notify frontend, check voice support, and auto-trigger partial redo
/// when the chapter already has a valid complete adopted recording in the active mode.
pub(crate) async fn apply(
    app: &tauri::AppHandle,
    project_id: &str,
    chapter_id: &str,
    edits: &[(ByteRange, Option<NarrationCue>)],
    mode_override: Option<ChapterAudioMode>,
) -> Result<StyleChangeReport, ChapterAudioError> {
    let database = db(app)?;
    let root = sources(app);
    let target = ChapterTarget {
        project_id,
        chapter_id,
    };
    let overrides = persist_overrides(&database, &root, target, edits).await?;

    let _ = ChapterNarrationStyleChanged {
        project_id: project_id.to_owned(),
        chapter_id: chapter_id.to_owned(),
    }
    .emit(app);

    let preferences = app
        .state::<std::sync::Arc<crate::app_state::AppState>>()
        .book_audio(project_id, None)
        .map(|settings| settings.preferences)
        .unwrap_or_default();
    let mode = active_mode(preferences.mode, mode_override);
    let state = app.state::<ChapterAudioState>();
    let valid_adopted = valid_adopted_run(&database, &state, target, mode).await?;
    let input = build_audio_input(
        app,
        &database,
        target,
        mode,
        preferences.voice.as_ref(),
        preferences.device,
        valid_adopted.as_ref(),
    )
    .await?;
    let plan_outcome = build_current_plan(app, &database, target, input.clone()).await?;
    let plan = match plan_outcome {
        plan::Outcome::Ready(plan) => plan,
        plan::Outcome::Blocked(_) => {
            let outcome = if valid_adopted.is_some() {
                StyleRedoOutcome::Blocked
            } else {
                StyleRedoOutcome::NoAdoptedAudio
            };
            return Ok(StyleChangeReport::no_redo(overrides, outcome, Vec::new()));
        }
    };

    let bindings = if plan.units.iter().any(|unit| {
        unit.config
            .as_ref()
            .is_some_and(|config| config.reference.is_some())
    }) {
        match mode {
            ChapterAudioMode::Narrator => {
                crate::voice_binding::narrator_binding(&database, project_id)
                    .await?
                    .into_iter()
                    .collect()
            }
            ChapterAudioMode::MultiRole => {
                crate::voice_binding::project_bindings(&database, project_id).await?
            }
        }
    } else {
        Vec::new()
    };
    let unsupported_voices = unsupported_voices_for_edits(&plan, &bindings, edits);
    let Some(adopted_row) = valid_adopted else {
        return Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::NoAdoptedAudio,
            unsupported_voices,
        ));
    };
    if !reuse::same_inputs(&adopted_row, &plan) {
        return Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::NoAdoptedAudio,
            unsupported_voices,
        ));
    }
    let adopted_units = store::units(&database, &adopted_row.id).await?;
    let scope = reuse::redo_scope(&adopted_row, &adopted_units, &plan, |unit| {
        state.readable_unit(unit)
    });
    if scope.redo_indexes().is_empty() {
        return Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::NoEffect,
            unsupported_voices,
        ));
    }

    match admission::start_audio(
        app.clone(),
        project_id.to_owned(),
        chapter_id.to_owned(),
        input,
        ChapterAudioStart::Fresh {
            inherit_from: Some(adopted_row.id),
        },
        None,
    )
    .await
    {
        Ok((view, _)) => Ok(StyleChangeReport {
            overrides,
            redo: StyleRedoOutcome::Started,
            run_id: Some(view.run.id),
            redo_units: view.run.redo_indexes.len() as u32,
            unsupported_voices,
        }),
        Err(ChapterAudioError::Busy) => Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::Busy,
            unsupported_voices,
        )),
        Err(ChapterAudioError::Blocked { .. }) => Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::Blocked,
            unsupported_voices,
        )),
        Err(ChapterAudioError::Conflict) => Ok(StyleChangeReport::no_redo(
            overrides,
            StyleRedoOutcome::NoEffect,
            unsupported_voices,
        )),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
#[path = "style_edit_test.rs"]
mod tests;
