//! Immutable v3 snapshots. Only the small manifest is mutable.
mod commands;
mod disk;
#[cfg(test)]
mod tests;
use crate::chapter_audio::NarrationCue;
pub(crate) use commands::{
    edit_reference_set, export_reference_version, freeze_for_binding, prepare_reference_version,
    preview_reference_version, recover_snapshots, reference_set,
};
// collect_commands! resolves the Tauri and Specta macros alongside each command.
pub(crate) use commands::{
    __cmd__edit_reference_set, __cmd__export_reference_version, __cmd__prepare_reference_version,
    __cmd__preview_reference_version, __cmd__reference_set, __specta__fn__edit_reference_set,
    __specta__fn__export_reference_version, __specta__fn__prepare_reference_version,
    __specta__fn__preview_reference_version, __specta__fn__reference_set,
    __tauri_command_name_edit_reference_set, __tauri_command_name_export_reference_version,
    __tauri_command_name_prepare_reference_version, __tauri_command_name_preview_reference_version,
    __tauri_command_name_reference_set,
};
pub(crate) use disk::load;

pub(super) async fn audition_reference(
    app: tauri::AppHandle,
    id: String,
    version: String,
) -> Result<VoiceCandidate, String> {
    commands::with_set(app, id.clone(), move |library, set| {
        set.active(&version)?;
        load(library, &id, &version)
    })
    .await
}
pub(super) use disk::remove_anchor;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use talechime::{VoiceAsset, VoiceCandidate};

const PROTECTED: &str = "protected";
const MISSING: &str = "unavailable";
const BUSY: &str = "busy";
const CONFLICT: &str = "conflict";
const LIMIT: usize = 16;
fn digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReferenceMapping {
    pub cue: NarrationCue,
    pub version: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct FrozenVersions {
    pub revision: u32,
    pub default_version: String,
    pub mappings: Vec<ReferenceMapping>,
}
impl FrozenVersions {
    pub(crate) fn valid(&self) -> bool {
        self.revision > 0
            && digest(&self.default_version)
            && self.mappings.len() <= 6
            && self.mappings.iter().enumerate().all(|(i, m)| {
                m.cue != NarrationCue::Plain
                    && digest(&m.version)
                    && !self.mappings[..i].iter().any(|p| p.cue == m.cue)
            })
    }
    pub(crate) fn select(&self, cue: Option<NarrationCue>) -> &str {
        self.mappings
            .iter()
            .find(|m| Some(m.cue) == cue)
            .map(|m| m.version.as_str())
            .unwrap_or(&self.default_version)
    }
    fn uses(&self, version: &str) -> bool {
        self.default_version == version || self.mappings.iter().any(|m| m.version == version)
    }
}

#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReferenceVersion {
    id: String,
    label: String,
    transcript: String,
    parent: Option<String>,
    duration: f64,
    bytes: u32,
    created_at: f64,
    source: String,
    available: bool,
    confirmed: bool,
}
impl ReferenceVersion {
    fn from_asset(a: &VoiceAsset) -> Self {
        Self {
            id: a.fingerprint().into(),
            label: a.name().into(),
            transcript: a.transcript().into(),
            parent: None,
            duration: a.duration_seconds(),
            bytes: a.wav_bytes() as u32,
            created_at: a.created_at_unix() as f64,
            source: "anchor".into(),
            available: true,
            confirmed: false,
        }
    }
}
#[derive(Clone, Serialize, Deserialize, specta::Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct ReferenceSet {
    revision: u32,
    anchor: String,
    default_version: String,
    versions: Vec<ReferenceVersion>,
    mappings: Vec<ReferenceMapping>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: u32,
    voice: String,
    set: ReferenceSet,
    receipts: BTreeMap<String, String>,
    #[serde(default)]
    confirmed_at: BTreeMap<String, u64>,
}
#[derive(Serialize, Deserialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum ReferenceEdit {
    Add {
        candidate: String,
        label: String,
        parent: Option<String>,
    },
    Rename {
        version: String,
        label: String,
    },
    Default {
        version: String,
    },
    Confirm {
        version: String,
        candidate: String,
    },
    Map {
        cue: NarrationCue,
        version: Option<String>,
    },
    Delete {
        version: String,
    },
}
struct Evidence {
    candidate: std::sync::Arc<VoiceCandidate>,
    heard: bool,
    source: &'static str,
}
fn label(value: &str) -> Result<String, String> {
    let s = value.trim();
    if s.is_empty() || s.chars().count() > 60 || s.chars().any(char::is_control) {
        return Err("invalid".into());
    }
    Ok(s.to_owned())
}
impl ReferenceSet {
    fn get(&self, id: &str) -> Result<&ReferenceVersion, String> {
        self.versions
            .iter()
            .find(|v| v.id == id)
            .ok_or_else(|| MISSING.into())
    }
    fn active(&self, id: &str) -> Result<&ReferenceVersion, String> {
        self.get(id).and_then(|v| {
            if v.available {
                Ok(v)
            } else {
                Err(MISSING.into())
            }
        })
    }
    fn freeze(&self, emotions: bool) -> FrozenVersions {
        FrozenVersions {
            revision: self.revision,
            default_version: self.default_version.clone(),
            mappings: if emotions {
                self.mappings.clone()
            } else {
                vec![]
            },
        }
    }
    fn validate(&self) -> Result<(), String> {
        if self.versions.is_empty()
            || self.versions.len() > LIMIT
            || self.versions[0].id != self.anchor
            || (self.revision > 0 && !self.freeze(true).valid())
            || (self.revision == 0
                && (self.default_version != self.anchor
                    || self.versions.len() != 1
                    || !self.mappings.is_empty()))
        {
            return Err(MISSING.into());
        }
        self.get(&self.default_version)?;
        for (i, v) in self.versions.iter().enumerate() {
            if !digest(&v.id)
                || v.label.trim().is_empty()
                || v.transcript.trim().is_empty()
                || self.versions[..i].iter().any(|p| p.id == v.id)
                || v.parent.as_ref().is_some_and(|p| !digest(p) || p == &v.id)
            {
                return Err(MISSING.into());
            }
        }
        for m in &self.mappings {
            if !self.get(&m.version)?.confirmed {
                return Err(MISSING.into());
            }
        }
        Ok(())
    }
    fn change(&mut self, edit: &ReferenceEdit, evidence: Option<&Evidence>) -> Result<(), String> {
        match edit {
            ReferenceEdit::Add {
                label: name,
                parent,
                ..
            } => {
                let e = evidence.ok_or(MISSING)?;
                let a = e.candidate.asset();
                if !matches!(a.source(), talechime::VoiceSource::Imported) || e.source == "saved" {
                    return Err(PROTECTED.into());
                }
                if self.versions.len() >= LIMIT {
                    return Err("limit".into());
                }
                if self.get(a.fingerprint()).is_ok() {
                    return Err("duplicate".into());
                }
                if let Some(id) = parent {
                    self.get(id)?;
                }
                let mut v = ReferenceVersion::from_asset(a);
                v.label = label(name)?;
                v.parent = parent.clone();
                v.source = e.source.into();
                // Playing a sample does not constitute approval for emotional selection.
                v.confirmed = false;
                self.versions.push(v);
            }
            ReferenceEdit::Default { version } => {
                self.active(version)?;
                self.default_version = version.clone();
            }
            ReferenceEdit::Rename {
                version,
                label: name,
            } => {
                self.versions
                    .iter_mut()
                    .find(|v| v.id == *version)
                    .ok_or(MISSING)?
                    .label = label(name)?;
            }
            ReferenceEdit::Confirm { version, .. } => {
                self.active(version)?;
                let e = evidence.ok_or(MISSING)?;
                if !e.heard || e.candidate.asset().fingerprint() != version {
                    return Err("unheard".into());
                }
                self.versions
                    .iter_mut()
                    .find(|v| v.id == *version)
                    .ok_or(MISSING)?
                    .confirmed = true;
            }
            ReferenceEdit::Map { cue, version } => {
                if *cue == NarrationCue::Plain {
                    return Err(PROTECTED.into());
                }
                if let Some(id) = version
                    && !self.active(id)?.confirmed
                {
                    return Err("unheard".into());
                }
                self.mappings.retain(|m| m.cue != *cue);
                if let Some(id) = version {
                    self.mappings.push(ReferenceMapping {
                        cue: *cue,
                        version: id.clone(),
                    })
                }
            }
            ReferenceEdit::Delete { version } => {
                if version == &self.anchor || self.freeze(true).uses(version) {
                    return Err(PROTECTED.into());
                }
                self.get(version)?;
                self.versions.retain(|v| v.id != *version);
            }
        }
        self.revision = self.revision.checked_add(1).ok_or(CONFLICT)?;
        self.validate()
    }
}
