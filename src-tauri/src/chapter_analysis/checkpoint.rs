//! Typed JSON persistence boundary for one chapter attribution window. No source bodies or in-flight drafts.
use super::{
    agent_core::{CoreReview, ValidatedAnalysis},
    windows::WindowIdentity,
};
use serde::{Deserialize, Serialize};

// Bump for changes to persisted analysis semantics. See docs/engineering.md.
pub(super) const WINDOW_VERSION: u32 = 12;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct ReviewProgress {
    pub run_id: String,
    pub generation: i64,
    pub review_window_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Generation {
    pub model: crate::llm::LlmModel,
    pub completion_options: rig_core::completion::GenerationOptions,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WindowReview {
    pub source_offset: u32,
    pub result: CoreReview,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Outcome {
    pub analysis: ValidatedAnalysis,
    pub review: WindowReview,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, sea_orm::FromJsonQueryResult)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WindowRecord {
    pub(super) format_version: u32,
    pub(super) plan: WindowIdentity,
    pub(super) context_hash: String,
    pub(super) configuration_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) emotion_revision: Option<String>,
    /// Absent in v9/v10, whose prompts never requested a cue.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) llm_cue: Option<bool>,
    pub(super) outcome: Option<Outcome>,
}
impl WindowRecord {
    pub(super) fn planned(
        plan: WindowIdentity,
        context_hash: String,
        configuration_hash: String,
        emotion_revision: Option<String>,
        llm_cue: bool,
    ) -> Self {
        Self {
            format_version: WINDOW_VERSION,
            plan,
            context_hash,
            configuration_hash,
            emotion_revision,
            llm_cue: Some(llm_cue),
            outcome: None,
        }
    }

    pub(super) fn validate(&self) -> bool {
        let valid_plan = match self.format_version {
            9 => self.llm_cue.is_none() && self.emotion_revision.is_none(),
            10 => self.llm_cue.is_none(),
            WINDOW_VERSION => self
                .llm_cue
                .is_some_and(|llm| !llm || self.emotion_revision.is_none()),
            _ => false,
        };
        valid_plan
            && self.outcome.as_ref().is_none_or(|outcome| {
                outcome.review.source_offset == self.plan.owned.start
                    && (self.llm_cue == Some(true)
                        || outcome.analysis.segments.iter().all(|s| s.cue.is_none()))
            })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> WindowIdentity {
        WindowIdentity {
            id: "attribution-window-0".into(),
            owned: super::super::types::ByteRange { start: 0, end: 3 },
            context: super::super::types::ByteRange { start: 0, end: 3 },
            anchor_hash: "hash".into(),
        }
    }
    #[test]
    fn json_boundary_rejects_old_and_unstructured_windows() {
        let record = WindowRecord::planned(plan(), "context".into(), "config".into(), None, false);
        let mut document = serde_json::to_value(&record).unwrap();
        document["analysis"] = serde_json::json!({});
        assert!(serde_json::from_value::<WindowRecord>(document).is_err());
        let mut old = record;
        old.format_version = 9;
        assert!(!old.validate());
        old.llm_cue = None;
        assert!(old.validate());
        old.emotion_revision = Some(castglean_emotion::REVISION.into());
        assert!(!old.validate());
        old.format_version = 10;
        assert!(old.validate());
        old.format_version = WINDOW_VERSION;
        assert!(!old.validate());
        old.llm_cue = Some(true);
        assert!(!old.validate());
        old.emotion_revision = None;
        assert!(old.validate());
        old.format_version = 8;
        assert!(!old.validate());
    }
    #[test]
    fn v6_window_is_rejected_at_json_boundary() {
        let value =
            serde_json::json!({"formatVersion":6,"plan":plan(),"checkpoint":null,"traces":{}});
        assert!(serde_json::from_value::<WindowRecord>(value).is_err());
    }
}
