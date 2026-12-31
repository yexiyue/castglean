use crate::engine::InferenceDevice;
use serde::{Deserialize, Serialize};

/// Bounded mono display peaks; playback still reads the original WAV.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct VoiceWaveform {
    pub duration: f64,
    pub peaks: Vec<Vec<f32>>,
}

/// Decoded reference audio staged in the studio session before candidate creation.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct StagedReferenceAudio {
    pub audio: String,
    pub file_name: String,
    pub duration: f64,
}

/// Local ASR transcription result for a staged reference audio.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct ReferenceTranscript {
    pub text: String,
    pub language: String,
}

/// Source that produced a suggested voice description.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DescriptionSource {
    Llm,
    Template,
}

/// Suggested description for a staged reference audio.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct GeneratedVoiceDescription {
    pub description: String,
    pub source: DescriptionSource,
    pub llm_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum VoiceSelection {
    Preset {
        voice: String,
    },
    Library {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        version: Option<String>,
    },
    Candidate {
        id: String,
    },
}
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum StudioRequest {
    Design {
        engine: String,
        device: InferenceDevice,
        name: String,
        description: String,
        text: String,
        seed: Option<u32>,
    },
    Audition {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        book: Option<crate::chapter_audio::plan::preview::BookExcerpt>,
        backend: String,
        model: String,
        device: InferenceDevice,
        voice: VoiceSelection,
        text: String,
        style: Option<String>,
    },
}
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct CandidateView {
    pub id: String,
    pub voice: super::super::LibraryVoice,
    pub audio: String,
    pub saved_id: Option<String>,
}
#[derive(Debug, Clone, Copy, Serialize, specta::Type, PartialEq)]
pub(crate) enum JobState {
    Queued,
    Running,
    Cancelling,
    Cancelled,
    Failed,
    Succeeded,
}
impl JobState {
    pub(super) fn terminal(self) -> bool {
        matches!(self, Self::Cancelled | Self::Failed | Self::Succeeded)
    }
}
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct StudioJob {
    pub started_at: u32,
    pub report: Option<crate::generation::GenerationReport>,
    pub completed: u32,
    pub total: u32,
    pub id: u32,
    pub sequence: u32,
    pub request: StudioRequest,
    pub state: JobState,
    pub stage: String,
    pub error: Option<String>,
    pub candidate: Option<String>,
    pub audio: Option<String>,
}
#[derive(Debug, Clone, Serialize, specta::Type)]
pub(crate) struct StudioSnapshot {
    pub sequence: u32,
    pub jobs: Vec<StudioJob>,
    pub candidates: Vec<CandidateView>,
}
#[derive(Clone, Serialize, specta::Type, tauri_specta::Event)]
pub(crate) struct StudioUpdate(pub StudioJob);

#[derive(Default, Clone)]
pub(super) struct JobOutput {
    pub report: Option<crate::generation::GenerationReport>,
    pub candidate: Option<String>,
    pub audio: Option<String>,
}
pub(super) type JobResult = Result<JobOutput, String>;
