#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    serde::Serialize,
    serde::Deserialize,
    specta::Type,
    schemars::JsonSchema,
)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NarrationCue {
    Plain,
    Joy,
    Warmth,
    Anger,
    Sadness,
    Tension,
    Surprise,
}

impl NarrationCue {
    pub(crate) fn from_prediction(prediction: &castglean_emotion::Prediction) -> Self {
        Self::from_emotions(prediction.emotions().map(|(label, _)| label))
    }

    fn from_emotions<'a>(labels: impl IntoIterator<Item = &'a str>) -> Self {
        // A primary emotion is required. Common co-labels may support it,
        // but e.g. disapproval on its own is not an instruction to sound angry.
        let labels = labels.into_iter().collect::<Vec<_>>();
        let compatible = |primary: &[&str], secondary: &[&str]| {
            labels.iter().any(|name| primary.contains(name))
                && labels
                    .iter()
                    .all(|name| primary.contains(name) || secondary.contains(name))
        };
        if compatible(
            &["joy", "amusement", "excitement"],
            &["relief", "approval", "pride", "admiration", "realization"],
        ) {
            Self::Joy
        } else if compatible(&["love", "caring", "gratitude"], &["relief", "joy"]) {
            Self::Warmth
        } else if compatible(&["anger", "annoyance"], &["disapproval"]) {
            Self::Anger
        } else if compatible(&["sadness", "grief", "disappointment"], &["remorse"]) {
            Self::Sadness
        } else if compatible(&["fear", "nervousness"], &["surprise"]) {
            Self::Tension
        } else if compatible(&["surprise"], &["realization", "curiosity", "confusion"]) {
            Self::Surprise
        } else {
            Self::Plain
        }
    }

    /// Long directions alongside a fixed transcript can cause VoxCPM to
    /// recite the reference on multi-paragraph dialogue.
    pub(super) fn role_instruction(self) -> Option<&'static str> {
        Some(match self {
            Self::Plain => return None,
            Self::Joy => "愉悦",
            Self::Warmth => "温柔",
            Self::Anger => "生气",
            Self::Sadness => "悲伤",
            Self::Tension => "紧张",
            Self::Surprise => "惊讶",
        })
    }

    pub(super) fn instruction(self, backend: &str) -> Option<&'static str> {
        // Qwen accepts a direction. VoxCPM wraps the description in parentheses.
        let (qwen, vox) = match self {
            Self::Plain => return None,
            Self::Joy => ("用轻快、愉悦的语气讲述。", "语气轻快愉悦"),
            Self::Warmth => ("用温柔、真挚的语气讲述。", "语气温柔真挚"),
            Self::Anger => ("语气带些怒意，保持克制。", "语气中透着克制的怒意"),
            Self::Sadness => ("用略带伤感的语气讲述。", "语气略带伤感"),
            Self::Tension => ("用略显紧张的语气讲述。", "语气略显紧张"),
            Self::Surprise => ("语气中带一点惊讶。", "语气略带惊讶"),
        };
        match backend {
            "qwen" => Some(qwen),
            "voxcpm" => Some(vox),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_selected_emotions_must_agree() {
        assert_eq!(
            NarrationCue::from_emotions(["joy", "amusement"]),
            NarrationCue::Joy
        );
        assert_eq!(NarrationCue::from_emotions(["fear"]), NarrationCue::Tension);
        assert_eq!(NarrationCue::from_emotions([]), NarrationCue::Plain);
        assert_eq!(
            NarrationCue::from_emotions(["anger", "annoyance", "disapproval"]),
            NarrationCue::Anger
        );
        assert_eq!(
            NarrationCue::from_emotions(["disapproval"]),
            NarrationCue::Plain
        );
        assert_eq!(
            NarrationCue::from_emotions(["surprise", "fear"]),
            NarrationCue::Tension
        );
        assert_eq!(
            NarrationCue::from_emotions(["joy", "relief", "love", "caring"]),
            NarrationCue::Warmth
        );
        for other in ["neutral", "grief", "desire", "unknown"] {
            assert_eq!(
                NarrationCue::from_emotions(["joy", other]),
                NarrationCue::Plain
            );
            assert_eq!(
                NarrationCue::from_emotions([other, "joy"]),
                NarrationCue::Plain
            );
        }
    }

    #[test]
    fn only_known_instruction_models_are_eligible() {
        use crate::engine::catalog::accepts_narration_style as supported;
        assert!(supported("qwen", "1.7b-customvoice"));
        assert!(supported("voxcpm", "2b-q8_0"));
        assert!(supported("voxcpm", "2b-bf16"));
        assert!(!supported("qwen", "0.6b-customvoice"));
        assert!(!supported("qwen", "1.7b-base"));
        assert!(!supported("voxcpm", "unknown"));
        assert!(!supported("omnivoice", "2b-bf16"));
        assert_eq!(NarrationCue::Joy.instruction("omnivoice"), None);
        assert_eq!(NarrationCue::Plain.instruction("qwen"), None);
    }

    #[test]
    fn descriptions_respect_sdk_limits_and_vox_delimiters() {
        for label in ["joy", "love", "anger", "grief", "fear", "surprise"] {
            let cue = NarrationCue::from_emotions([label]);
            for backend in ["qwen", "voxcpm"] {
                let instruction = cue.instruction(backend).unwrap();
                assert!(!instruction.trim().is_empty());
                assert!(instruction.chars().count() <= 200);
                assert!(!instruction.contains(['(', ')']));
            }
        }
    }
}
