//! 基础库到应用语义的投影，不导出基础库类型和内部路径。
use super::*;
use std::collections::HashSet;

impl LibraryVoice {
    pub(super) fn from_asset(
        a: &talechime::VoiceAsset,
        official: Option<OfficialProvenance>,
    ) -> Self {
        Self {
            id: a.id().into(),
            name: a.name().into(),
            transcript: a.transcript().into(),
            description: a.description().map(str::to_owned),
            analysis: super::analysis::official(a.fingerprint()),
            origin: match official {
                Some(provenance) => VoiceOrigin::Official(provenance),
                None => match a.source() {
                    talechime::VoiceSource::Imported => VoiceOrigin::Imported,
                    talechime::VoiceSource::Designed(engine) => VoiceOrigin::Designed {
                        engine: engine.clone(),
                    },
                },
            },
            created_at: a.created_at_unix() as f64,
            imported_at: a.imported_at_unix() as f64,
            bytes: a.wav_bytes() as f64,
            duration: a.duration_seconds(),
        }
    }
}
impl From<&talechime::VoiceAsset> for LibraryVoice {
    fn from(a: &talechime::VoiceAsset) -> Self {
        Self::from_asset(a, None)
    }
}
impl VoiceState {
    // The SDK uses a non-waiting filesystem lock even for inventory reads.
    pub(super) fn lock_catalog(&self) -> Result<std::sync::MutexGuard<'_, ()>, VoiceError> {
        self.catalog_reads
            .lock()
            .map_err(|_| VoiceError::new(VoiceFailure::Unavailable))
    }

    /// Read-only host view. Matching and routing do not need the UI's permission rows.
    pub(crate) fn catalog_voices(&self) -> Result<Vec<talechime::VoiceAsset>, VoiceError> {
        let _read = self.lock_catalog()?;
        Ok(self.library.inventory().map_err(VoiceError::from)?.assets)
    }

    pub(super) fn inventory(
        &self,
        official: &official::InstalledOfficial,
    ) -> Result<VoiceInventory, VoiceError> {
        let _read = self.lock_catalog()?;
        let inventory = self.library.inventory().map_err(VoiceError::from)?;
        let mut permissions = self
            .permissions
            .lock()
            .map_err(|_| VoiceError::new(VoiceFailure::Unavailable))?;
        let mut personal_casting = Vec::new();
        for asset in inventory.assets.iter().filter(|a| {
            !a.transcript().trim().is_empty()
                && !official.reserved_fingerprints.contains(a.fingerprint())
        }) {
            let mode = permissions
                .get(asset.id())
                .filter(|(fp, _)| fp == asset.fingerprint())
                .map(|(_, mode)| *mode)
                .unwrap_or(PersonalCasting::Off);
            personal_casting.push(PersonalPermission {
                id: asset.id().into(),
                fingerprint: asset.fingerprint().into(),
                mode,
            });
        }
        permissions.retain(|id, _| {
            personal_casting
                .iter()
                .any(|p| &p.id == id && p.mode != PersonalCasting::Off)
        });
        drop(permissions);
        Ok(VoiceInventory {
            analysis_models: vec![],
            personal_casting,
            voices: inventory
                .assets
                .iter()
                .map(|asset| {
                    let mut row = LibraryVoice::from_asset(
                        asset,
                        official
                            .by_local_id
                            .get(asset.id())
                            .filter(|(fingerprint, _)| fingerprint == asset.fingerprint())
                            .map(|(_, origin)| origin.clone()),
                    );
                    row.analysis = self.analysis.get(asset.fingerprint());
                    row
                })
                .collect(),
            diagnostics: inventory
                .diagnostics
                .into_iter()
                .map(|d| VoiceDiagnostic {
                    id: d.id,
                    error: d.error.into(),
                })
                .collect(),
        })
    }
}
pub(super) fn preview(
    id: u32,
    p: &talechime::ImportPreview,
    packages: &super::official::VerifiedPackages,
) -> VoiceImportPreview {
    VoiceImportPreview {
        id,
        entries: p
            .entries()
            .iter()
            .map(|e| ImportVoiceEntry {
                official_terms: packages.terms(e.index),
                index: e.index as u32,
                voice: LibraryVoice::from(&e.asset),
                sources: e.sources.iter().map(|s| s.package_index as u32).collect(),
                existing_id: e.existing_id.clone(),
                existing_voice: e.existing_asset.as_ref().map(LibraryVoice::from),
                conflicts: e
                    .conflicts
                    .iter()
                    .map(|c| match c {
                        talechime::ImportConflict::AlreadyPresent => VoiceConflict::AlreadyPresent,
                        talechime::ImportConflict::MetadataDifference => {
                            VoiceConflict::MetadataDifference
                        }
                        talechime::ImportConflict::IdentityConflict => {
                            VoiceConflict::IdentityConflict
                        }
                        talechime::ImportConflict::SameName => VoiceConflict::SameName,
                        talechime::ImportConflict::DuplicateContent => {
                            VoiceConflict::DuplicateContent
                        }
                    })
                    .collect(),
            })
            .collect(),
    }
}

impl VoiceState {
    pub(super) fn set_permission(
        &self,
        reserved_fingerprints: &HashSet<String>,
        permission: PersonalPermission,
    ) -> Result<(), VoiceError> {
        let _read = self.lock_catalog()?;
        let asset = self.library.get(&permission.id).map_err(VoiceError::from)?;
        if asset.fingerprint() != permission.fingerprint || asset.transcript().trim().is_empty() {
            return Err(VoiceError::new(VoiceFailure::StalePreview));
        }
        if reserved_fingerprints.contains(asset.fingerprint()) {
            return Err(VoiceError::new(VoiceFailure::Conflict));
        }
        let mut grants = self
            .permissions
            .lock()
            .map_err(|_| VoiceError::new(VoiceFailure::Unavailable))?;
        if permission.mode == PersonalCasting::Off {
            grants.remove(&permission.id);
        } else {
            grants.insert(permission.id, (permission.fingerprint, permission.mode));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn qwen_automatic_and_manual_casting_share_reference_limits() {
        for seconds in [0.99, 15.01] {
            assert!(!supports_duration("qwen", "1.7b-base", seconds));
        }
        for seconds in [1.0, 15.0] {
            assert!(supports_duration("qwen", "1.7b-base", seconds));
        }
        assert!(supports_duration("voxcpm", "2b-q8_0", 15.01));
    }
    #[test]
    fn duration_limits_follow_each_fixed_reference_loader() {
        for (backend, model, max) in [
            ("qwen", "0.6b-base", 15.),
            ("indextts", "2.5", 15.),
            ("moss", "realtime-1.7b", 10.),
            ("moss", "nano-candle", 30.),
            ("voxcpm", "2b-q8_0", 30.),
            ("omnivoice", "0.6b", 30.),
            ("cosyvoice3", "0.5b", 30.),
        ] {
            assert!(supports_duration(backend, model, 1.));
            assert!(supports_duration(backend, model, max));
            for seconds in [0.999, max + 0.001, f64::INFINITY, f64::NAN] {
                assert!(
                    !supports_duration(backend, model, seconds),
                    "{backend}/{model}"
                );
            }
        }
    }

    #[test]
    fn concurrent_catalog_readers_do_not_report_a_busy_library() {
        let root = tempfile::tempdir().unwrap();
        let state = std::sync::Arc::new(VoiceState::new(root.path().join("voices")).unwrap());
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut bytes,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..24000 {
            writer.write_sample(0_i16).unwrap();
        }
        writer.finalize().unwrap();
        state
            .library
            .create(
                "public-voice",
                "公开样例",
                bytes.get_ref(),
                "公开参考音频",
                Some("验收测试描述"),
                talechime::VoiceSource::Imported,
            )
            .unwrap();
        let empty_official = official::InstalledOfficial::default();
        let read_mode = || {
            state
                .inventory(&empty_official)
                .unwrap()
                .personal_casting
                .remove(0)
        };
        let mut item = read_mode();
        assert_eq!(item.mode, PersonalCasting::Off);
        item.mode = PersonalCasting::Female;
        state.set_permission(&HashSet::new(), item.clone()).unwrap();
        assert_eq!(read_mode().mode, PersonalCasting::Female);
        let mut stale = item.clone();
        stale.fingerprint.push('x');
        assert!(state.set_permission(&HashSet::new(), stale).is_err());
        item.mode = PersonalCasting::Off;
        state.set_permission(&HashSet::new(), item).unwrap();
        assert_eq!(read_mode().mode, PersonalCasting::Off);
        let start = std::sync::Arc::new(std::sync::Barrier::new(8));
        let readers: Vec<_> = (0..8)
            .map(|_| {
                let state = state.clone();
                let read_mode = || {
                    state
                        .inventory(&official::InstalledOfficial::default())
                        .unwrap()
                        .personal_casting
                        .remove(0)
                };
                let mut item = read_mode();
                assert_eq!(item.mode, PersonalCasting::Off);
                item.mode = PersonalCasting::Female;
                state.set_permission(&HashSet::new(), item.clone()).unwrap();
                assert_eq!(read_mode().mode, PersonalCasting::Female);
                let mut stale = item.clone();
                stale.fingerprint.push('x');
                assert!(state.set_permission(&HashSet::new(), stale).is_err());
                item.mode = PersonalCasting::Off;
                state.set_permission(&HashSet::new(), item).unwrap();
                assert_eq!(read_mode().mode, PersonalCasting::Off);
                let start = start.clone();
                std::thread::spawn(move || {
                    start.wait();
                    for _ in 0..32 {
                        assert_eq!(state.catalog_voices().unwrap().len(), 1);
                    }
                })
            })
            .collect();
        for reader in readers {
            reader.join().unwrap();
        }
    }

    #[test]
    fn official_provenance_excludes_voice_from_personal_casting_grants() {
        let root = tempfile::tempdir().unwrap();
        let state = VoiceState::new(root.path().join("voices")).unwrap();
        let mut bytes = std::io::Cursor::new(Vec::new());
        let mut writer = hound::WavWriter::new(
            &mut bytes,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24000,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )
        .unwrap();
        for _ in 0..24000 {
            writer.write_sample(0_i16).unwrap();
        }
        writer.finalize().unwrap();
        let asset = state
            .library
            .create(
                "official-voice",
                "海潮",
                bytes.get_ref(),
                "官方参考音频",
                Some("旁白"),
                talechime::VoiceSource::Imported,
            )
            .unwrap();
        let provenance = OfficialProvenance {
            official_id: "narrator-01".into(),
            group: "narrator".into(),
            gender: Some(VoiceGender::Male),
            attribution: "CastGlean".into(),
            terms: "test".into(),
            models: vec!["qwen/1.7b-base".into()],
            preview_model: "qwen/1.7b-base".into(),
        };
        let mut installed = official::InstalledOfficial::default();
        installed
            .reserved_fingerprints
            .insert(asset.fingerprint().to_owned());
        installed.by_local_id.insert(
            asset.id().to_owned(),
            (asset.fingerprint().to_owned(), provenance.clone()),
        );

        let inventory = state.inventory(&installed).unwrap();
        assert!(inventory.personal_casting.is_empty());
        assert_eq!(inventory.voices.len(), 1);
        assert_eq!(
            inventory.voices[0].origin,
            VoiceOrigin::Official(provenance)
        );
        // A different recording may have replaced this ID between the two reads.
        installed.by_local_id.get_mut(asset.id()).unwrap().0 = "different".into();
        assert!(!matches!(
            state.inventory(&installed).unwrap().voices[0].origin,
            VoiceOrigin::Official(_)
        ));
        let err = state
            .set_permission(
                &installed.reserved_fingerprints,
                PersonalPermission {
                    id: asset.id().to_owned(),
                    fingerprint: asset.fingerprint().to_owned(),
                    mode: PersonalCasting::Male,
                },
            )
            .unwrap_err();
        assert_eq!(err.code, VoiceFailure::Conflict);
    }
}
