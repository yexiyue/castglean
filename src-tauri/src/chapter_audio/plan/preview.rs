//! Project auditions use the frozen passage and the chapter planner, without
//! writing a run, altering assignments or starting an online analysis.
use super::{ByteRange, NarrationStyle, budget, segmentation, units};
use crate::{
    chapter_analysis as analysis,
    chapter_audio::{self, ChapterAudioError, ChapterAudioMode},
    engine::{self, EngineState, SynthesisMode},
    generation::GenerationReport,
    tts_routing::Language,
};
use std::collections::BTreeMap;
use tauri::Manager;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BookExcerpt {
    pub project_id: String,
    pub chapter_id: String,
    pub range: ByteRange,
    pub mode: ChapterAudioMode,
}

pub(crate) struct Part {
    pub text: String,
    pub instruction: Option<String>,
    pub mode: SynthesisMode,
}

impl BookExcerpt {
    pub(crate) async fn plan(
        &self,
        app: &tauri::AppHandle,
        text: &str,
        engine_id: (&str, &str),
        preset: Option<&str>,
        report: &mut GenerationReport,
        mut stage: impl FnMut(&str),
    ) -> Result<Vec<Part>, ChapterAudioError> {
        let (backend, model) = engine_id;
        let db = chapter_audio::db(app)?;
        let source = analysis::analysis_binding(&db, &self.project_id, &self.chapter_id).await?;
        let excerpt = analysis::FrozenExcerpt {
            source: source.clone(),
            range: self.range.clone(),
        };
        let root = chapter_audio::sources(app);
        let expected = text.to_owned();
        let (full, range) = tokio::task::spawn_blocking(move || {
            let full = analysis::read_analysis_text(&root, &excerpt.source)?;
            if excerpt.audition_in(&full)? != expected {
                return Err(ChapterAudioError::InvalidData);
            }
            let start = excerpt.range.start as usize;
            let offset = full[start..excerpt.range.end as usize]
                .find(&expected)
                .ok_or(ChapterAudioError::InvalidData)?
                + start;
            Ok((
                full,
                ByteRange {
                    start: offset as u32,
                    end: (offset + expected.len()) as u32,
                },
            ))
        })
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)??;

        let capable = preset.is_some() && engine::catalog::accepts_narration_style(backend, model);
        let auto = capable && crate::app_state::auto_style_enabled(app, &self.project_id);
        let mut overrides = BTreeMap::new();
        if capable {
            for item in analysis::narration_style_overrides(&db, &source).await? {
                overrides.insert(item.range, item.cue);
            }
        }
        let mut spans = vec![(range.clone(), None)];
        let mut local = self.mode == ChapterAudioMode::Narrator;
        if auto
            && !local
            && let Some(state) =
                analysis::analysis_state(&db, &self.project_id, &self.chapter_id).await?
        {
            let version =
                analysis::analysis_version(&db, &self.project_id, &state.current_version_id)
                    .await?;
            if version.dependencies.source == source {
                local = version.format_version < 4;
                let pieces: Vec<_> = version
                    .segments
                    .into_iter()
                    .filter_map(|s| {
                        let start = range.start.max(s.range.start);
                        let end = range.end.min(s.range.end);
                        (start < end).then_some((ByteRange { start, end }, s.cue))
                    })
                    .collect();
                if !pieces.is_empty() {
                    spans = pieces;
                }
            }
        }
        let engine = app.state::<EngineState>();
        let cache = crate::app_state::speech::use_wetts(app).then(|| {
            engine
                .download_config()
                .map(|c| c.cache_dir)
                .unwrap_or_default()
        });
        report.rules_only = cache.is_none();
        let limit = budget(backend, model);
        let start = range.start;
        let (full, ranges) = tokio::task::spawn_blocking(move || {
            let mut ranges = Vec::new();
            let mut cursor = start;
            for (span, cue) in spans {
                if cursor != span.start
                    || full.get(span.start as usize..span.end as usize).is_none()
                {
                    return Err(ChapterAudioError::InvalidData);
                }
                cursor = span.end;
                for (piece, manual) in units::styled_ranges(&full, span, &overrides) {
                    for (range, stats) in
                        segmentation::planned_ranges(&full, piece, cache.as_deref(), limit)
                    {
                        ranges.push((range, stats, manual, cue));
                    }
                }
            }
            if cursor != range.end {
                return Err(ChapterAudioError::InvalidData);
            }
            Ok((full, ranges))
        })
        .await
        .map_err(|_| ChapterAudioError::ReadFailed)??;
        let session = if auto
            && local
            && ranges
                .iter()
                .any(|(_, _, explicit, analyzed)| explicit.is_none() && analyzed.is_none())
        {
            let app = app.clone();
            tokio::task::spawn_blocking(move || app.state::<EngineState>().analysis_session())
                .await
                .ok()
                .flatten()
        } else {
            None
        };
        let mut parts = vec![];
        for (range, stats, explicit, analyzed) in ranges {
            let slice = &full[range.start as usize..range.end as usize];
            if slice.trim().is_empty() {
                continue;
            }
            report.wetts += stats.wetts;
            report.fallback += stats.fallback;
            let style = if let Some(cue) = explicit {
                report.explicit += 1;
                NarrationStyle::explicit(cue)
            } else if let Some(cue) = analyzed {
                report.annotated += 1;
                NarrationStyle::analyzed(cue)
            } else if let Some(session) = &session {
                if report.classified + report.classification_failed == 0 {
                    stage("analyzing_tone");
                }
                let prefix = &full[source.start as usize..range.start as usize];
                let mut style = NarrationStyle::pending(source.start);
                style
                    .resolve_pending(Some(session), prefix, slice, report)
                    .await;
                style
            } else {
                NarrationStyle::Off {}
            };
            let instruction = preset
                .and_then(|voice| style.instruction(backend, model, voice))
                .map(str::to_owned);
            report.directed += u32::from(instruction.is_some());
            let mode = if limit.is_some() && Language::of(slice) == Language::Chinese {
                SynthesisMode::Planned
            } else {
                SynthesisMode::Chapter
            };
            parts.push(Part {
                text: slice.into(),
                instruction,
                mode,
            });
        }
        if report.explicit + report.classified + report.annotated + report.classification_failed
            == 0
        {
            report.tone_skip = Some(GenerationReport::skip_reason(
                preset.is_none(),
                capable,
                auto,
                !local,
            ));
        }
        Ok(parts)
    }
}
