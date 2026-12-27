//! Read and validate a pinned release. No disk reads or installation state here.
use super::{INVALID, OfficialVoice};
use crate::engine::InferenceDevice;
use crate::voices::{CloneModel, OfficialProvenance, VoiceGender};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy)]
pub(super) struct Pin {
    pub repo: &'static str,
    pub commit: &'static str,
    pub sha256: &'static str,
    pub json: &'static [u8],
}

pub(super) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn hex(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

#[derive(Deserialize, Clone)]
pub(super) struct File {
    pub path: String,
    pub bytes: u32,
    pub sha256: String,
}
impl File {
    pub fn valid(&self, path: &str, limit: u32) -> bool {
        self.path == path && (1..=limit).contains(&self.bytes) && hex(&self.sha256, 64)
    }
    pub fn matches(&self, bytes: &[u8]) -> bool {
        bytes.len() == self.bytes as usize && digest(bytes) == self.sha256
    }
}
#[derive(Deserialize)]
pub(super) struct Files {
    pub package: File,
    pub preview: File,
    license: File,
}
#[derive(Deserialize)]
struct License {
    terms: String,
    attribution: String,
    source: String,
    permissions: Vec<String>,
}
#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Stage {
    Pilot,
    Full,
    Selected,
}

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Passed,
    Tested,
    Failed,
    Untested,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    engine: String,
    revision: String,
    language: String,
    device: String,
    #[serde(rename = "use")]
    usage: String,
    model: String,
    status: Outcome,
    reference_rate: Option<u32>,
    reference_ms: Option<u32>,
    means: Option<Vec<f64>>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Voice {
    pub(super) id: String,
    pub(super) asset: String,
    name: String,
    age: String,
    gender: String,
    pitch: String,
    timbre: String,
    tags: Vec<String>,
    license: License,
    matrix: Vec<Row>,
    preview_index: usize,
    pub(super) fingerprint: String,
    pub(super) asset_digest: String,
    pub(super) reference_sha256: String,
    pub(super) transcript_sha256: String,
    pub files: Files,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u32,
    stage: Stage,
    release: String,
    min_client: String,
    groups: HashMap<String, Vec<String>>,
    voices: Vec<Voice>,
}
pub(super) struct Snapshot {
    pub pin: Pin,
    pub min_client: String,
    pub(super) release: String,
    pub(super) voices: Vec<Voice>,
}
impl Pin {
    pub fn load(self) -> Result<Snapshot, String> {
        if self.json.len() > 1 << 20 || digest(self.json) != self.sha256 || !hex(self.commit, 40) {
            return Err(INVALID.into());
        }
        let m: Manifest = serde_json::from_slice(self.json).map_err(|_| INVALID)?;
        let mut groups = HashMap::<String, Vec<String>>::new();
        let mut ids = HashSet::new();
        let mut assets = HashSet::new();
        let mut recordings = HashSet::new();
        if m.version != 1 || m.release.is_empty() || !(1..=32).contains(&m.voices.len()) {
            return Err(INVALID.into());
        }
        for v in &m.voices {
            let id = &v.id;
            if !ids.insert(id)
                || !assets.insert(&v.asset)
                || !recordings.insert(&v.reference_sha256)
                || !v.valid(m.stage)
            {
                return Err(INVALID.into());
            }
            groups.entry(v.group().into()).or_default().push(id.clone());
        }
        if groups != m.groups {
            return Err(INVALID.into());
        }
        Ok(Snapshot {
            pin: self,
            min_client: m.min_client,
            release: m.release,
            voices: m.voices,
        })
    }
}
impl Snapshot {
    pub fn find(&self, id: &str) -> Result<&Voice, String> {
        self.voices
            .iter()
            .find(|v| v.id == id)
            .ok_or_else(|| INVALID.into())
    }
    pub fn select(&self, ids: &[String]) -> Result<Vec<&Voice>, String> {
        let mut seen = HashSet::new();
        if ids.is_empty() || ids.len() > self.voices.len() || !ids.iter().all(|i| seen.insert(i)) {
            return Err(INVALID.into());
        }
        ids.iter().map(|id| self.find(id)).collect()
    }
}
impl Voice {
    pub(super) fn terms(&self) -> crate::voices::OfficialTerms {
        crate::voices::OfficialTerms {
            attribution: self.license.attribution.clone(),
            terms: self.license.terms.clone(),
        }
    }

    pub(super) fn matches_asset(&self, asset: &talechime::VoiceAsset) -> bool {
        self.matches_package_asset(asset, &self.asset_digest)
    }

    pub(super) fn matches_package_asset(
        &self,
        asset: &talechime::VoiceAsset,
        expected_digest: &str,
    ) -> bool {
        asset.id() == self.asset
            && asset.fingerprint() == self.fingerprint
            && asset.asset_digest() == expected_digest
    }

    pub(super) fn voice_gender(&self) -> Option<VoiceGender> {
        match self.gender.as_str() {
            "男" | "男声" => Some(VoiceGender::Male),
            "女" | "女声" => Some(VoiceGender::Female),
            _ => None,
        }
    }

    pub(super) fn group(&self) -> &str {
        self.id.rsplit_once('-').map_or("", |x| x.0)
    }
    fn valid(&self, stage: Stage) -> bool {
        let id = &self.id;
        let group = self.group();
        let base = format!("voices/{group}/{id}");
        !group.is_empty()
            && id.len() <= 64
            && id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            && self.files.package.valid(&format!("{base}.voice"), 16 << 20)
            && self.files.preview.valid(&format!("{base}.wav"), 6 << 20)
            && self
                .files
                .license
                .valid(&format!("{base}.license.json"), 1 << 20)
            && [
                &self.asset,
                &self.name,
                &self.license.terms,
                &self.license.attribution,
                &self.license.source,
            ]
            .iter()
            .all(|s| !s.trim().is_empty())
            && self.license.permissions == ["redistribution", "preview", "cloning", "synthesis"]
            && [
                &self.fingerprint,
                &self.asset_digest,
                &self.reference_sha256,
                &self.transcript_sha256,
            ]
            .iter()
            .all(|s| hex(s, 64))
            && self.matrix.iter().all(|row| row.valid(stage))
            && self
                .matrix
                .get(self.preview_index)
                .is_some_and(Row::recorded)
    }
    pub(super) fn provenance(&self) -> OfficialProvenance {
        let sample = &self.matrix[self.preview_index];
        let preview_model = format!("{}/{}", sample.engine, sample.model);
        let mut models = Vec::new();
        for row in self
            .matrix
            .iter()
            .filter(|r| r.recorded() && r.clone_device().is_some())
        {
            let label = format!("{}/{}", row.engine, row.model);
            if !models.contains(&label) {
                models.push(label);
            }
        }
        OfficialProvenance {
            official_id: self.id.clone(),
            group: self.group().into(),
            gender: self.voice_gender(),
            attribution: self.license.attribution.clone(),
            terms: self.license.terms.clone(),
            models,
            preview_model,
        }
    }

    pub(super) fn into_view(self, local_id: Option<String>) -> OfficialVoice {
        let provenance = self.provenance();
        let installed = local_id.is_some();
        OfficialVoice {
            analysis: crate::voices::analysis::official(&self.fingerprint),
            group: provenance.group,
            gender: provenance.gender,
            id: provenance.official_id,
            name: self.name,
            description: format!(
                "{} · {} · {}音区，声线{}。{}",
                self.gender,
                self.age,
                self.pitch,
                self.timbre,
                self.tags.join("、")
            ),
            terms: provenance.terms,
            attribution: provenance.attribution,
            models: provenance.models,
            preview_model: provenance.preview_model,
            bytes: self.files.package.bytes,
            installed,
            local_id,
        }
    }

    pub(super) fn approved_clones(self) -> Vec<CloneModel> {
        self.matrix
            .into_iter()
            .filter_map(Row::approved_clone)
            .collect()
    }
}

impl Row {
    fn recorded(&self) -> bool {
        matches!(self.status, Outcome::Passed | Outcome::Tested)
    }

    fn valid(&self, stage: Stage) -> bool {
        if !self.recorded() {
            return true;
        }
        self.language == "zh"
            && self.usage == "clone"
            && !self.revision.trim().is_empty()
            && !self.model.trim().is_empty()
            && !self.engine.trim().is_empty()
            && if stage == Stage::Selected {
                self.status == Outcome::Tested
                    && self.clone_device().is_some()
                    && self.means.is_none()
                    && matches!(self.reference_rate, Some(8000..=96000))
                    && matches!(self.reference_ms, Some(1000..=60000))
            } else {
                self.status == Outcome::Passed
            }
    }

    fn clone_device(&self) -> Option<InferenceDevice> {
        match self.device.as_str() {
            "cpu" => Some(InferenceDevice::Cpu),
            "metal" => Some(InferenceDevice::Metal),
            _ => None,
        }
    }

    fn approved_clone(self) -> Option<CloneModel> {
        if !self.recorded() {
            return None;
        }
        let device = self.clone_device()?;
        Some(CloneModel {
            backend: self.engine,
            model: self.model,
            revision: self.revision,
            device,
        })
    }
}
