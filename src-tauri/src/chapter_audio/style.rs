//! A unit's direction is independent of the loaded speech engine.
use crate::engine::EmotionSession;
use castglean_emotion::REVISION;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, LazyLock};

mod cue;
pub(crate) use cue::{NarrationCue, supported as cue_supported};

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
        context: StyleContext,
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

    fn context(&self) -> Option<&StyleContext> {
        match self {
            Self::Off {} | Self::Explicit { .. } => None,
            Self::Pending { context } | Self::Resolved { context, .. } => Some(context),
        }
    }

    pub(super) fn valid_for(&self, backend: &str, model: &str, start: u32, done: bool) -> bool {
        match self {
            Self::Off {} => true,
            Self::Pending { .. } if done => false,
            Self::Pending { context } | Self::Resolved { context, .. } => {
                context.chapter_start == start
                    && context.policy == *POLICY
                    && cue::supported(backend, model)
            }
            Self::Explicit { .. } => cue::supported(backend, model),
        }
    }

    /// A fresh automatic request can inherit a decision for the same context.
    pub(super) fn matches_plan(&self, planned: &Self) -> bool {
        match planned {
            Self::Pending { context } => self.context() == Some(context),
            _ => self == planned,
        }
    }

    pub(super) fn instruction(&self, backend: &str) -> Option<&'static str> {
        match self {
            Self::Resolved { cue, .. } | Self::Explicit { cue } => cue.instruction(backend),
            _ => None,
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
            context: StyleContext {
                policy: POLICY.clone(),
                chapter_start: 0,
            },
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
                context: self.clone(),
                cue: NarrationCue::from_prediction(&prediction),
            };
        }
        NarrationStyle::Off {}
    }
}

/// The SDK flag also covers models that only support voice design.
pub(super) fn supports(entry: &crate::engine::ModelEntry) -> bool {
    entry.capabilities.style && cue::supported(&entry.backend, &entry.model)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decisions_are_bound_to_the_context_and_policy() {
        let saved = NarrationStyle::joyful();
        let pending = NarrationStyle::pending(0);
        assert!(saved.matches_plan(&pending));
        assert!(!saved.matches_plan(&NarrationStyle::pending(3)));
        assert!(!saved.matches_plan(&NarrationStyle::Off {}));
        let mut plain = NarrationStyle::Resolved {
            context: saved.context().unwrap().clone(),
            cue: NarrationCue::Plain,
        };
        assert_eq!(plain.instruction("qwen"), None);
        assert!(plain.matches_plan(&pending));
        assert!(!plain.matches_plan(&NarrationStyle::Off {}));
        assert!(!saved.matches_plan(&plain));
        if let NarrationStyle::Resolved { context, .. } = &mut plain {
            context.policy.push_str("-different");
        }
        assert!(!plain.matches_plan(&pending));

        let explicit = NarrationStyle::explicit(NarrationCue::Anger);
        assert!(explicit.valid_for("qwen", "1.7b-customvoice", 0, true));
        assert!(!explicit.valid_for("kokoro", "1.1-zh-g2pw", 0, true));
        assert!(explicit.instruction("qwen").is_some());
        assert!(explicit.matches_plan(&NarrationStyle::explicit(NarrationCue::Anger)));
        assert!(!explicit.matches_plan(&NarrationStyle::explicit(NarrationCue::Joy)));
        assert!(!explicit.matches_plan(&pending));
        assert!(!saved.matches_plan(&explicit));
        assert!(!NarrationStyle::Off {}.matches_plan(&explicit));
    }
}
