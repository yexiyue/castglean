//! Only finite, anonymous outcomes leave the host. Media identifiers and
//! listening intervals are local inputs, never event properties.
mod cohort;
mod creation;
pub(crate) use creation::{CloneSaveFacts, Creation};
#[cfg(test)]
mod tests;
#[cfg(test)]
pub(crate) use tests::assert_played_version;
mod worker;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;
pub(super) use worker::Service;

const DAY: u64 = 86_400_000;
const WINDOW: u64 = 7 * DAY;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, specta::Type, Default)]
#[serde(rename_all = "snake_case")]
pub(crate) enum CloneEntry {
    Setup,
    Library,
    Project,
    ModelCenter,
    #[default]
    Other,
}

#[derive(Deserialize, specta::Type)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct CloneListeningSpan {
    session: String,
    sequence: u32,
    run_id: String,
    unit_index: u32,
    media_id: String,
    start_ms: f64,
    end_ms: f64,
    elapsed_ms: f64,
    ended_at: f64,
    rate: f64,
}
impl CloneListeningSpan {
    fn valid(&self, now: u64) -> bool {
        let media = self.end_ms - self.start_ms;
        self.sequence > 0
            && self.session.len() == 36
            && uuid::Uuid::parse_str(&self.session).is_ok()
            && [self.run_id.len(), self.media_id.len()]
                .iter()
                .all(|n| (1..=128).contains(n))
            && self.ended_at.fract() == 0.0
            && self.ended_at <= now as f64
            && now as f64 - self.ended_at <= 10_000.
            && (0.25..=4.).contains(&self.rate)
            && self.elapsed_ms > 0.
            && self.elapsed_ms <= 2000.
            && self.start_ms >= 0.
            && media > 0.
            && (media - self.rate * self.elapsed_ms).abs() <= 100.
    }
}

struct Voice {
    id: String,
    fingerprint: String,
}

impl Voice {
    fn new(id: &str, fingerprint: &str) -> Self {
        Self {
            id: id.to_owned(),
            fingerprint: fingerprint.to_owned(),
        }
    }
}

enum Signal {
    Created {
        voice: Voice,
        creation: Creation,
    },
    Version(Voice),
    Applied {
        voice: Voice,
        narrator: bool,
        confirmed: bool,
    },
    Generated {
        voice: Voice,
        narrator: bool,
        model: creation::CloneModel,
        device: &'static str,
    },
    Played(CloneListeningSpan),
}

struct Outcome {
    name: &'static str,
    fields: Value,
}
impl Outcome {
    fn new(name: &'static str, mut fields: Value) -> Self {
        fields["clone_schema"] = json!(1);
        Self { name, fields }
    }
}

fn submit(app: &tauri::AppHandle, signal: Signal) {
    if let Some(service) = app.try_state::<Service>() {
        service.submit(signal);
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn record_clone_listening(app: tauri::AppHandle, span: CloneListeningSpan) {
    if span.valid(now_ms()) {
        submit(&app, Signal::Played(span));
    }
}

pub(crate) fn created(app: &tauri::AppHandle, id: &str, fingerprint: &str, creation: Creation) {
    submit(
        app,
        Signal::Created {
            voice: Voice::new(id, fingerprint),
            creation,
        },
    );
}
pub(crate) fn version(app: &tauri::AppHandle, id: &str, fingerprint: &str) {
    submit(app, Signal::Version(Voice::new(id, fingerprint)));
}
pub(crate) fn applied(
    app: &tauri::AppHandle,
    id: &str,
    fingerprint: &str,
    narrator: bool,
    confirmed: bool,
) {
    submit(
        app,
        Signal::Applied {
            voice: Voice::new(id, fingerprint),
            narrator,
            confirmed,
        },
    );
}

fn model_code(backend: &str, model: &str) -> creation::CloneModel {
    // Match the same closed vocabulary as preview feedback.
    serde_json::from_value(json!(format!("{backend}/{model}")))
        .unwrap_or(creation::CloneModel::Other)
}

pub(crate) fn synthesized(
    app: &tauri::AppHandle,
    id: &str,
    fingerprint: &str,
    narrator: bool,
    backend: &str,
    model: &str,
    device: &str,
) {
    let device = match device {
        "cpu" | "Cpu" => "Cpu",
        "metal" | "Metal" => "Metal",
        "cuda" | "Cuda" => "Cuda",
        _ => return,
    };
    submit(
        app,
        Signal::Generated {
            voice: Voice::new(id, fingerprint),
            narrator,
            model: model_code(backend, model),
            device,
        },
    );
}
