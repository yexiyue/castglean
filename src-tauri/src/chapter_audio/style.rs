//! A unit's direction is independent of the loaded speech engine.
use crate::engine::EmotionSession;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, LazyLock};
use taletwill_emotion::REVISION;

mod cue;
use crate::engine::catalog::accepts_narration_style;
pub(crate) use cue::NarrationCue;

// Bump when changing context selection, classification or instruction wording.
static POLICY: LazyLock<String> = LazyLock::new(|| format!("liudev-v1:{REVISION}"));

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct StyleContext {
    policy: String,
    chapter_start: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum NarrationStyle {
    // A struct variant also rejects stray fields such as a cue on a disabled unit.
    Off {},
    Pending {
        context: StyleContext,
    },
    Resolved {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        context: Option<StyleContext>,
        cue: NarrationCue,
    },
    Explicit {
        cue: NarrationCue,
    },
}

impl NarrationStyle {
    pub(super) fn pending(chapter_start: u32) -> Self {
        Self::Pending {
            context: StyleContext {
                policy: POLICY.clone(),
                chapter_start,
            },
        }
    }

    pub(super) fn explicit(cue: NarrationCue) -> Self {
        Self::Explicit { cue }
    }

    pub(super) fn analyzed(cue: NarrationCue) -> Self {
        Self::Resolved { context: None, cue }
    }

    pub(super) async fn resolve_pending(
        &mut self,
        session: Option<&Arc<EmotionSession>>,
        prefix: &str,
        text: &str,
        report: &mut crate::generation::GenerationReport,
    ) {
        if let Self::Pending { context } = self {
            *self = context.resolve(session, prefix, text).await;
            if matches!(self, Self::Resolved { .. }) {
                report.classified += 1;
            } else {
                report.classification_failed += 1;
            }
        }
    }

    fn context(&self) -> Option<&StyleContext> {
        match self {
            Self::Off {} | Self::Explicit { .. } => None,
            Self::Pending { context } => Some(context),
            Self::Resolved { context, .. } => context.as_ref(),
        }
    }

    pub(super) fn valid_for(&self, backend: &str, model: &str, start: u32, done: bool) -> bool {
        match self {
            Self::Off {} => true,
            Self::Pending { .. } if done => false,
            Self::Pending { context }
            | Self::Resolved {
                context: Some(context),
                ..
            } => {
                context.chapter_start == start
                    && context.policy == *POLICY
                    && accepts_narration_style(backend, model)
            }
            Self::Resolved { context: None, .. } | Self::Explicit { .. } => {
                accepts_narration_style(backend, model)
            }
        }
    }

    /// A fresh automatic request can inherit a decision for the same context.
    pub(super) fn matches_plan(&self, planned: &Self) -> bool {
        match planned {
            Self::Pending { context } => self.context() == Some(context),
            _ => self == planned,
        }
    }

    pub(super) fn instruction(
        &self,
        backend: &str,
        model: &str,
        voice: &str,
    ) -> Option<&'static str> {
        let (Self::Resolved { cue, .. } | Self::Explicit { cue }) = self else {
            return None;
        };
        if crate::engine::role_preset(backend, model, voice).is_some()
            || (backend == "voxcpm" && crate::engine::use_narrator(backend, Some(model), voice))
        {
            cue.role_instruction()
        } else {
            cue.instruction(backend)
        }
    }

    pub(super) fn view(&self) -> Option<super::types::ChapterAudioUnitStyle> {
        match self {
            Self::Resolved { cue, .. } => Some(super::types::ChapterAudioUnitStyle {
                cue: *cue,
                source: super::types::ChapterAudioStyleSource::Auto,
            }),
            Self::Explicit { cue } => Some(super::types::ChapterAudioUnitStyle {
                cue: *cue,
                source: super::types::ChapterAudioStyleSource::Explicit,
            }),
            _ => None,
        }
    }

    #[cfg(test)]
    pub(super) fn joyful() -> Self {
        Self::Resolved {
            context: Some(StyleContext {
                policy: POLICY.clone(),
                chapter_start: 0,
            }),
            cue: NarrationCue::Joy,
        }
    }
}

impl StyleContext {
    /// Failure disables the direction. A successful neutral prediction remains resolved.
    pub(super) async fn resolve(
        &self,
        session: Option<&Arc<EmotionSession>>,
        prefix: &str,
        text: &str,
    ) -> NarrationStyle {
        if let Some(session) = session
            && let Some(prediction) = session.predict(prefix, text).await
        {
            return NarrationStyle::Resolved {
                context: Some(self.clone()),
                cue: NarrationCue::from_prediction(&prediction),
            };
        }
        NarrationStyle::Off {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn anchored_roles_and_narrator_use_short_directions() {
        use NarrationCue::*;
        for (cue, expected) in [
            (Plain, None),
            (Joy, Some("愉悦")),
            (Warmth, Some("温柔")),
            (Anger, Some("生气")),
            (Sadness, Some("悲伤")),
            (Tension, Some("紧张")),
            (Surprise, Some("惊讶")),
        ] {
            for style in [NarrationStyle::analyzed(cue), NarrationStyle::explicit(cue)] {
                assert_eq!(
                    style.instruction("voxcpm", "2b-q8_0", "cg-v1-m-deep"),
                    expected
                );
                assert_eq!(style.instruction("voxcpm", "2b-q8_0", "narrator"), expected);
                for (model, voice) in [("2b-q8_0", "unknown"), ("2b-bf16", "cg-v1-m-deep")] {
                    assert_eq!(
                        style.instruction("voxcpm", model, voice),
                        cue.instruction("voxcpm")
                    );
                }
            }
        }
    }

    #[test]
    fn decisions_are_bound_to_the_context_and_policy() {
        let saved = NarrationStyle::joyful();
        let pending = NarrationStyle::pending(0);
        assert!(saved.matches_plan(&pending));
        assert!(!saved.matches_plan(&NarrationStyle::pending(3)));
        assert!(!saved.matches_plan(&NarrationStyle::Off {}));
        let mut plain = NarrationStyle::Resolved {
            context: Some(saved.context().unwrap().clone()),
            cue: NarrationCue::Plain,
        };
        assert_eq!(
            plain.instruction("qwen", "1.7b-customvoice", "uncle_fu"),
            None
        );
        assert!(plain.matches_plan(&pending));
        assert!(!plain.matches_plan(&NarrationStyle::Off {}));
        assert!(!saved.matches_plan(&plain));
        if let NarrationStyle::Resolved {
            context: Some(context),
            ..
        } = &mut plain
        {
            context.policy.push_str("-different");
        }
        assert!(!plain.matches_plan(&pending));

        let analyzed = NarrationStyle::analyzed(NarrationCue::Warmth);
        assert!(analyzed.valid_for("qwen", "1.7b-customvoice", 0, true));
        assert!(!analyzed.valid_for("kokoro", "1.1-zh-g2pw", 0, true));
        assert!(analyzed.matches_plan(&NarrationStyle::analyzed(NarrationCue::Warmth)));
        assert!(!analyzed.matches_plan(&NarrationStyle::analyzed(NarrationCue::Joy)));
        assert!(!analyzed.matches_plan(&pending));

        let explicit = NarrationStyle::explicit(NarrationCue::Anger);
        assert!(explicit.valid_for("qwen", "1.7b-customvoice", 0, true));
        assert!(!explicit.valid_for("kokoro", "1.1-zh-g2pw", 0, true));
        assert!(
            explicit
                .instruction("qwen", "1.7b-customvoice", "uncle_fu")
                .is_some()
        );
        assert!(explicit.matches_plan(&NarrationStyle::explicit(NarrationCue::Anger)));
        assert!(!explicit.matches_plan(&NarrationStyle::explicit(NarrationCue::Joy)));
        assert!(!explicit.matches_plan(&pending));
        assert!(!saved.matches_plan(&explicit));
        assert!(!NarrationStyle::Off {}.matches_plan(&explicit));
    }
}
