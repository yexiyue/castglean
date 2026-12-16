//! Parameter types own both tool schemas and decoding; no retired tool aliases.
pub(super) use crate::chapter_analysis::SelectionAttributionReply as SuggestSelectionAttribution;
use crate::{
    novel_import::splitting::RuleVariant, project::Correction, project::detection::HeadingRule,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct Directory {
    #[serde(default)]
    pub page: u32,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct SearchHeadings {
    pub source_id: String,
    pub pattern: String,
    pub page: u32,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ReadContext {
    pub source_id: String,
    pub line: u32,
    #[schemars(range(min = 1, max = 30))]
    pub count: u32,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct FinishSplitting {
    pub plan: SplittingPlan,
}
#[derive(Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum SplittingPlan {
    Rules {
        #[schemars(length(max = 32))]
        rules: Vec<HeadingRule>,
    },
    Boundaries {
        #[schemars(length(max = 100))]
        corrections: Vec<Correction>,
    },
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CompareRules {
    #[schemars(length(min = 1, max = 4))]
    pub variants: Vec<RuleVariant>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ReadAnalysis {
    #[serde(default, deserialize_with = "crate::ai::tool_input::present")]
    pub chapter_id: Option<String>,
    #[serde(default)]
    pub page: u32,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct AnalyzeChapter {
    #[serde(default, deserialize_with = "crate::ai::tool_input::present")]
    pub chapter_id: Option<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct AnalyzeChapters {
    #[schemars(length(min = 1, max = 8))]
    pub chapter_ids: Vec<String>,
}
#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct CastVoices {
    /// 用户对选角建议或候选试听的要求原文。自动配声并开听由 listen_to_chapter 处理。
    #[serde(default)]
    pub requirements: Option<String>,
}

pub(super) fn finish_schema() -> Value {
    let mut schema = rig_core::tool::args_schema::<FinishSplitting>();
    // Explicit null keeps the source heading/default group; omission has the same
    // domain meaning but must retain its original accepted wire identity.
    if let Some(plans) = schema["properties"]["plan"]["oneOf"].as_array_mut() {
        for plan in plans {
            if plan["properties"].get("corrections").is_some() {
                for field in ["title", "volumeId"] {
                    plan["properties"]["corrections"]["items"]["properties"][field]["type"] =
                        serde_json::json!(["string", "null"]);
                }
            }
        }
    }
    schema
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct RequestInput {
    /// A short question whose answer is needed to continue this task.
    #[schemars(length(min = 1, max = 2048))]
    pub message: String,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct ListenToChapter {
    /// Exact number of consecutive chapters explicitly requested by the user, including the current one.
    /// Omit for the single-chapter character-voices request.
    pub chapter_count: Option<u32>,
}

#[derive(Deserialize, JsonSchema)]
#[serde(rename_all = "snake_case")]
pub(super) enum StyleChoice {
    Auto,
    Plain,
    Joy,
    Warmth,
    Anger,
    Sadness,
    Tension,
    Surprise,
}

impl StyleChoice {
    pub(super) fn into_cue(self) -> Option<crate::chapter_audio::NarrationCue> {
        use crate::chapter_audio::NarrationCue as Cue;
        match self {
            Self::Auto => None,
            Self::Plain => Some(Cue::Plain),
            Self::Joy => Some(Cue::Joy),
            Self::Warmth => Some(Cue::Warmth),
            Self::Anger => Some(Cue::Anger),
            Self::Sadness => Some(Cue::Sadness),
            Self::Tension => Some(Cue::Tension),
            Self::Surprise => Some(Cue::Surprise),
        }
    }
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct NarrationStyleEdit {
    /// Segment ID from read_analysis (preferred when the chapter is analyzed).
    #[serde(default)]
    pub segment_id: Option<String>,
    /// 0-based source line number (same coordinate as read_context).
    #[serde(default)]
    pub line: Option<u32>,
    /// Explicit UTF-8 byte start offset within the chapter (pair with end).
    #[serde(default)]
    pub start: Option<u32>,
    /// Explicit UTF-8 byte end offset within the chapter (pair with start).
    #[serde(default)]
    pub end: Option<u32>,
    /// Target style: "auto" restores automatic mode; other values set an explicit cue.
    pub style: StyleChoice,
}

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub(super) struct SetNarrationStyle {
    /// Omit to target the frozen current chapter.
    #[serde(default, deserialize_with = "crate::ai::tool_input::present")]
    pub chapter_id: Option<String>,
    /// Controlled narration style edits to apply directly without user confirmation.
    #[schemars(length(min = 1, max = 20))]
    pub edits: Vec<NarrationStyleEdit>,
}

pub(super) enum Command {
    UpdatePlan(crate::ai::plan::UpdatePlan),
    ListenToChapter(ListenToChapter),
    RequestInput(RequestInput),
    Directory(Directory),
    SearchHeadings(SearchHeadings),
    ReadContext(ReadContext),
    FinishSplitting(FinishSplitting),
    CompareRules(CompareRules),
    ReadAnalysis(ReadAnalysis),
    AnalyzeChapter(AnalyzeChapter),
    AnalyzeChapters(AnalyzeChapters),
    CastVoices(CastVoices),
    SetNarrationStyle(SetNarrationStyle),
    SuggestSelectionAttribution(SuggestSelectionAttribution),
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundary_plan_retains_nulls_and_rejects_unknown_fields() {
        let parsed:FinishSplitting=serde_json::from_value(serde_json::json!({"plan":{"kind":"boundaries","corrections":[{"sourceId":"s","line":0,"include":true,"title":null,"volumeId":null}]}})).unwrap();
        let SplittingPlan::Boundaries { corrections } = parsed.plan else {
            panic!("wrong plan")
        };
        assert!(corrections[0].title.is_none());
        let schema = finish_schema();
        let plans = schema["properties"]["plan"]["oneOf"].as_array().unwrap();
        let boundary = plans
            .iter()
            .find(|p| p["properties"].get("corrections").is_some())
            .unwrap();
        assert_eq!(
            boundary["properties"]["corrections"]["items"]["properties"]["title"]["type"],
            serde_json::json!(["string", "null"])
        );
        assert!(
            serde_json::from_value::<FinishSplitting>(
                serde_json::json!({"plan":{"kind":"rules","rules":[],"extra":true}})
            )
            .is_err()
        );
    }
}
