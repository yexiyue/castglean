use super::super::StagedReferenceAudio;
use serde::{Deserialize, Serialize};
use specta::Type;

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ListenOwner {
    Listen,
    Returning,
    Pending,
    Main,
    Closed,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ListenStage {
    Queued,
    Isolating,
    Transcribing,
    Ready,
    Failed,
    Cancelled,
}

#[derive(Clone, Serialize, Type)]
pub(crate) struct ListenCapture {
    pub id: String,
    pub waiting: bool,
    pub stopping: bool,
    pub peak: f32,
    pub ms: u32,
}

#[derive(Clone, Serialize, Type)]
pub(crate) struct ListenClip {
    pub id: String,
    pub revision: u32,
    pub source_kind: String,
    pub original: StagedReferenceAudio,
    pub isolated: Option<StagedReferenceAudio>,
    pub selected: StagedReferenceAudio,
    pub selected_isolated: bool,
    pub interrupted: bool,
    pub limited: bool,
    pub stage: ListenStage,
    pub error: Option<String>,
    pub transcript: String,
}

#[derive(Clone, Serialize, Type)]
pub(crate) struct ListenSnapshot {
    pub ticket: String,
    pub sequence: u32,
    pub owner: ListenOwner,
    pub source: Option<String>,
    pub capture: Option<ListenCapture>,
    pub capacity: u32,
    pub clips: Vec<ListenClip>,
    pub error: Option<String>,
}

#[derive(Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ListenAction {
    Start {
        source: String,
        smart: bool,
        isolate: bool,
        replace: Option<String>,
    },
    Manual {
        capture: String,
    },
    Stop {
        capture: String,
        discard: bool,
    },
    Finish,
    Accept,
    Release,
    Discard,
    Resize {
        width: u32,
        height: u32,
    },
    Delete {
        clip: String,
        revision: u32,
    },
    Cancel {
        clip: String,
        revision: u32,
    },
    Retry {
        clip: String,
        revision: u32,
    },
}
