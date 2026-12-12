//! An optional direction for one immutable narration unit. The first pass
//! freezes the decision so a retake does not need the classifier again.
use super::plan::UnitConfig;
use crate::engine::EmotionSession;
use castglean_emotion::REVISION;
use std::sync::Arc;

mod cue;
use cue::Cue;

// Bump when changing context selection, classification or instruction wording.
static POLICY: std::sync::LazyLock<String> =
    std::sync::LazyLock::new(|| format!("liudev-v1:{REVISION}"));

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct NarrationStyle {
    policy: String,
    pub(super) chapter_start: u32,
    // None means pending. Plain is a completed prediction with no instruction.
    cue: Option<Cue>,
}

impl NarrationStyle {
    pub(super) fn pending(chapter_start: u32) -> Self {
        Self {
            policy: POLICY.clone(),
            chapter_start,
            cue: None,
        }
    }

    pub(super) fn valid_for(&self, config: &UnitConfig) -> bool {
        self.policy == *POLICY && cue::supported(&config.backend, &config.model)
    }

    pub(super) fn matches_plan(&self, planned: &Self) -> bool {
        self.policy == planned.policy
            && self.chapter_start == planned.chapter_start
            && (planned.cue.is_none() || self.cue == planned.cue)
    }

    /// A load or prediction failure must not become a successful decision.
    pub(super) async fn resolve(
        mut self,
        session: Option<&Arc<EmotionSession>>,
        prefix: &str,
        text: &str,
    ) -> Option<Self> {
        let prediction = session?.predict(prefix, text).await?;
        self.cue = Some(Cue::from_prediction(&prediction));
        Some(self)
    }

    pub(super) fn instruction(&self, backend: &str) -> Option<&'static str> {
        self.cue?.instruction(backend)
    }

    pub(super) fn pending_prediction(&self) -> bool {
        self.cue.is_none()
    }

    #[cfg(test)]
    pub(super) fn joyful() -> Self {
        Self {
            cue: Some(Cue::Joy),
            ..Self::pending(0)
        }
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
        let mut saved = NarrationStyle::joyful();
        assert!(saved.matches_plan(&NarrationStyle::pending(0)));
        assert!(!saved.matches_plan(&NarrationStyle::pending(3)));
        let mut plain = saved.clone();
        plain.cue = Some(Cue::Plain);
        assert!(!saved.matches_plan(&plain));
        saved.policy.push_str("-different");
        assert!(!saved.matches_plan(&NarrationStyle::pending(0)));
    }
}
