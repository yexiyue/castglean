//! Reconcile a release against verified local assets without trusting a receipt alone.
use super::{
    INVALID, IO, OfficialCatalog, VoiceState,
    catalog::{Snapshot, Voice, digest},
    download,
};
use crate::voices::{CastingReference, OfficialProvenance, casting::ReviewedReferences};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    io::Write,
    path::Path,
};
use talechime::{VoiceAsset, VoiceLibrary};

#[derive(Default)]
pub(in crate::voices) struct InstalledOfficial {
    pub reserved_fingerprints: HashSet<String>,
    pub by_local_id: HashMap<String, (String, OfficialProvenance)>,
}

enum Reconciliation {
    Catalog,
    VerifiedOnly,
}

impl Snapshot {
    pub(super) fn project(
        self,
        state: &VoiceState,
        data: &Path,
    ) -> Result<OfficialCatalog, String> {
        let release = self.release.clone();
        let voices = self.resolve(state, data, Reconciliation::Catalog, |voice, local| {
            let mut view = voice.into_view(local.as_ref().map(|asset| asset.id().to_owned()));
            if let Some(asset) = local {
                view.analysis = state.analysis.get(asset.fingerprint());
            }
            Some(view)
        })?;
        Ok(OfficialCatalog { release, voices })
    }

    pub(super) fn reserved_fingerprints(&self) -> HashSet<String> {
        self.voices
            .iter()
            .map(|voice| voice.fingerprint.clone())
            .collect()
    }

    pub(super) fn installed_official(self, state: &VoiceState, data: &Path) -> InstalledOfficial {
        let reserved_fingerprints = self.reserved_fingerprints();
        let entries = self
            .resolve(state, data, Reconciliation::VerifiedOnly, |voice, local| {
                let asset = local?;
                Some((
                    asset.id().to_owned(),
                    (asset.fingerprint().to_owned(), voice.provenance()),
                ))
            })
            .unwrap_or_default();
        InstalledOfficial {
            reserved_fingerprints,
            by_local_id: entries.into_iter().collect(),
        }
    }

    pub(super) fn reviewed(self, state: &VoiceState, data: &Path) -> ReviewedReferences {
        let fingerprints = self.reserved_fingerprints();
        // A damaged installation must not suppress unrelated personal recordings.
        let installed = self.roles(state, data).unwrap_or_default();
        ReviewedReferences {
            fingerprints,
            installed,
        }
    }

    pub(super) fn roles(
        self,
        state: &VoiceState,
        data: &Path,
    ) -> Result<Vec<CastingReference>, String> {
        self.resolve(state, data, Reconciliation::VerifiedOnly, |voice, local| {
            let asset = local?;
            let analysis = state.analysis.get(asset.fingerprint());
            CastingReference::reviewed(
                asset,
                analysis,
                voice.voice_gender(),
                voice.group() == "narrator",
                voice.approved_clones(),
            )
        })
    }

    fn resolve<T>(
        self,
        state: &VoiceState,
        data: &Path,
        mode: Reconciliation,
        project: impl Fn(Voice, Option<VoiceAsset>) -> Option<T>,
    ) -> Result<Vec<T>, String> {
        let _guard = crate::voices::lock_catalog();
        let receipts = download::directory(data, self.pin.sha256)?;
        let mut result = Vec::new();
        for voice in self.voices {
            // A directory read must report failures. A broken recording must not
            // remove unrelated verified voices from the library or the casting pool.
            let local = match voice.installed_asset(&state.library, data, &receipts, &self.release)
            {
                Ok(local) => local,
                Err(_) if matches!(mode, Reconciliation::VerifiedOnly) => continue,
                Err(error) => return Err(error),
            };
            if let Some(item) = project(voice, local) {
                result.push(item);
            }
        }
        Ok(result)
    }
}

impl Voice {
    pub(super) fn inspect(
        &self,
        library: &VoiceLibrary,
        path: &Path,
    ) -> Result<Option<String>, String> {
        self.inspect_package(library, path, &self.asset_digest)
    }

    fn inspect_package(
        &self,
        library: &VoiceLibrary,
        path: &Path,
        expected_digest: &str,
    ) -> Result<Option<String>, String> {
        let preview = library
            .inspect_import(&[path.to_owned()], Default::default(), &Default::default())
            .map_err(|_| INVALID)?;
        let [entry] = preview.entries() else {
            return Err(INVALID.into());
        };
        if !self.matches_package_asset(&entry.asset, expected_digest) {
            return Err(INVALID.into());
        }
        Ok(entry.existing_id.clone())
    }

    fn verify_local(&self, library: &VoiceLibrary, id: &str) -> Result<Option<VoiceAsset>, String> {
        let (asset, wav) = match library.load(id) {
            Ok(pair) => pair,
            Err(_) if !library.exists(id) => return Ok(None),
            Err(_) => return Err(IO.into()),
        };
        Ok((asset.fingerprint() == self.fingerprint
            && digest(&wav) == self.reference_sha256
            && digest(asset.transcript().as_bytes()) == self.transcript_sha256)
            .then_some(asset))
    }

    fn cached_import(&self, library: &VoiceLibrary, data: &Path) -> Result<Option<String>, String> {
        if let Some(cached) = download::cached(data, &self.files.package)? {
            return self.inspect(library, &cached);
        }
        let Some((previous, expected_digest)) = super::previous::package(self) else {
            return Ok(None);
        };
        let Some(cached) = download::cached(data, &previous)? else {
            return Ok(None);
        };
        self.inspect_package(library, &cached, expected_digest)
    }

    fn installed_asset(
        &self,
        library: &VoiceLibrary,
        data: &Path,
        root: &Path,
        release: &str,
    ) -> Result<Option<VoiceAsset>, String> {
        let path = root.join(format!("{}.installed.json", self.id));
        if let Some(receipt) = Receipt::read(&path)
            && receipt.matches(self, release)
            && let Some(asset) = self.verify_local(library, &receipt.local)?
        {
            return Ok(Some(asset));
        }
        // Recover from an import committed before receipt publication, including
        // a conflict resolved under a new local id.
        let Some(id) = self.cached_import(library, data)? else {
            return Ok(None);
        };
        let Some(asset) = self.verify_local(library, &id)? else {
            return Ok(None);
        };
        Receipt {
            version: 1,
            id: self.id.clone(),
            release: release.into(),
            reference: self.reference_sha256.clone(),
            local: id,
        }
        .save(&path)?;
        Ok(Some(asset))
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    version: u8,
    id: String,
    release: String,
    reference: String,
    local: String,
}

impl Receipt {
    fn read(path: &Path) -> Option<Self> {
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_file() || meta.len() >= 4096 {
            return None;
        }
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }

    fn matches(&self, voice: &Voice, release: &str) -> bool {
        self.version == 1
            && self.release == release
            && self.id == voice.id
            && self.reference == voice.reference_sha256
            && self.local.parse::<talechime::VoiceId>().is_ok()
    }

    fn save(&self, path: &Path) -> Result<(), String> {
        let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or(IO)?).map_err(|_| IO)?;
        tmp.write_all(&serde_json::to_vec(self).map_err(|_| IO)?)
            .map_err(|_| IO)?;
        tmp.persist(path).map_err(|_| IO)?;
        Ok(())
    }
}
