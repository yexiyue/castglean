//! Observed work only. A downloaded resource is never evidence of inference.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GenerationReport {
    pub tone_skip: Option<ToneSkip>,
    pub wetts: u32,
    pub fallback: u32,
    pub rules_only: bool,
    pub classified: u32,
    pub classification_failed: u32,
    pub annotated: u32,
    pub explicit: u32,
    pub directed: u32,
    pub load_ms: u32,
    pub synth_ms: u32,
    pub audio_ms: u32,
}

pub(crate) fn millis(ms: f64) -> u32 {
    ms.round() as u32
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ToneSkip {
    Disabled,
    Unsupported,
    Reference,
    MissingModel,
    NoAnnotation,
}

impl GenerationReport {
    pub(crate) fn skip_reason(
        reference: bool,
        capable: bool,
        enabled: bool,
        multi: bool,
    ) -> ToneSkip {
        if reference {
            ToneSkip::Reference
        } else if !capable {
            ToneSkip::Unsupported
        } else if !enabled {
            ToneSkip::Disabled
        } else if multi {
            ToneSkip::NoAnnotation
        } else {
            ToneSkip::MissingModel
        }
    }
}
