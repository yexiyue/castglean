//! Candidate and media lifetimes. No model or frontend state lives here.
use super::*;
use std::{
    collections::BTreeMap,
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Weak},
};
use talechime::{VoiceCandidate, VoiceLibrary};
use tempfile::{NamedTempFile, TempDir};

#[derive(Clone, Copy, Debug, serde::Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub(super) enum Input {
    File,
    Mic,
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Provenance {
    pub input: Input,
    pub processed: bool,
}

// Shared by queued imports, current clips, undo and preview. Released
// copies still count until playback lets go.
const STAGED_BYTES: usize = 256 * 1024 * 1024;
const MEDIA_LIMIT: usize = 40;
const AUDIO_BYTES: usize = 25 * 1024 * 1024;
pub(super) struct Media {
    bytes: usize,
    pub provenance: Option<Provenance>,
    pub file: NamedTempFile,
    pub waveform: Option<VoiceWaveform>,
    pub asset: Option<String>,
    pub leases: std::collections::HashSet<String>,
    pub retained: bool,
    pub normalized_source: Option<(PathBuf, std::time::SystemTime)>,
}
struct Candidate {
    played: bool,
    provenance: Option<Provenance>,
    reference: Arc<VoiceCandidate>,
    view: CandidateView,
}
pub(super) struct Store {
    _lease: std::fs::File,
    root: TempDir,
    candidates: BTreeMap<String, Candidate>,
    pub media: BTreeMap<String, Media>,
    recording: Option<(Weak<()>, usize)>,
}
impl Store {
    pub fn new(cache: PathBuf) -> anyhow::Result<Self> {
        let cache = cache.join("voice-studio");
        std::fs::create_dir_all(&cache)?;
        recover(&cache, std::time::Duration::from_secs(300))?;
        let root = tempfile::Builder::new()
            .prefix("session-")
            .tempdir_in(cache)?;
        let lease = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(root.path().join(".lease"))?;
        lease.try_lock()?;
        Ok(Self {
            _lease: lease,
            root,
            candidates: BTreeMap::new(),
            media: BTreeMap::new(),
            recording: None,
        })
    }
    pub fn imported_name(&self, id: &str) -> Result<&str, String> {
        let voice = &self
            .candidates
            .get(id)
            .ok_or("unknown candidate")?
            .view
            .voice;
        if !matches!(voice.origin, super::super::VoiceOrigin::Imported) {
            return Err("not an imported candidate".into());
        }
        Ok(&voice.name)
    }
    pub fn mark_played(&mut self, id: &str, audio: &str) -> Result<(), String> {
        self.imported_name(id)?;
        if !self.media.get(audio).is_some_and(|m| !m.leases.is_empty()) {
            return Err("audition is not playing".into());
        }
        self.candidates
            .get_mut(id)
            .ok_or("unknown candidate")?
            .played = true;
        Ok(())
    }
    pub fn save_path(&self, id: &str) -> &'static str {
        if self
            .candidates
            .get(id)
            .is_some_and(|candidate| candidate.played)
        {
            "previewed"
        } else {
            "direct"
        }
    }
    pub fn already_saved(&self, id: &str) -> bool {
        self.candidates
            .get(id)
            .is_some_and(|candidate| candidate.view.saved_id.is_some())
    }
    pub fn candidates(&self) -> Vec<CandidateView> {
        self.candidates.values().map(|c| c.view.clone()).collect()
    }
    pub fn reference(&self, id: &str) -> Result<Arc<VoiceCandidate>, String> {
        self.candidates
            .get(id)
            .map(|c| c.reference.clone())
            .ok_or("unknown candidate".into())
    }
    pub fn add(&mut self, candidate: VoiceCandidate) -> Result<CandidateView, String> {
        let total: usize = self
            .candidates
            .values()
            .map(|c| c.reference.wav().len())
            .sum();
        if self.candidates.len() >= 8
            || candidate.wav().len() > 25 * 1024 * 1024
            || total + candidate.wav().len() > 200 * 1024 * 1024
        {
            return Err("candidate budget exceeded; discard a candidate first".into());
        }
        let id = candidate.asset().id().to_owned();
        if self.candidates.contains_key(&id) {
            return Err("candidate identity collision".into());
        }
        let audio = self.audio(candidate.wav(), None)?;
        let view = CandidateView {
            id: id.clone(),
            voice: candidate.asset().into(),
            audio,
            saved_id: None,
        };
        self.candidates.insert(
            id,
            Candidate {
                played: false,
                provenance: None,
                reference: Arc::new(candidate),
                view: view.clone(),
            },
        );
        Ok(view)
    }
    // The startup caller, then the session, owns the reservation. Dropping it
    // releases both limits without taking the store lock from the watchdog.
    fn recording_bytes(&self) -> Option<usize> {
        self.recording
            .as_ref()
            .and_then(|(owner, bytes)| (owner.strong_count() != 0).then_some(*bytes))
    }
    pub(super) fn reserve_recording(
        &mut self,
        owner: Weak<()>,
        bytes: usize,
    ) -> Result<(), String> {
        if owner.strong_count() == 0 {
            return Err("recording_expired".into());
        }
        if self.recording_bytes().is_some() {
            return Err("input_busy".into());
        }
        self.check_staging(bytes)?;
        self.check_audio(bytes)?;
        self.recording = Some((owner, bytes));
        Ok(())
    }
    pub(super) fn stage_recording(
        &mut self,
        reservation: Arc<()>,
        wav: &[u8],
    ) -> Result<String, String> {
        // Exchange the reservation for the actual WAV under the same store lock.
        drop(reservation);
        self.stage(
            wav,
            Provenance {
                input: Input::Mic,
                processed: false,
            },
        )
    }
    fn check_audio(&self, bytes: usize) -> Result<(), String> {
        let reserved = usize::from(self.recording_bytes().is_some());
        if bytes > AUDIO_BYTES || self.media.len() + reserved >= MEDIA_LIMIT {
            return Err("audio budget exceeded".into());
        }
        Ok(())
    }
    pub fn audio(&mut self, wav: &[u8], asset: Option<String>) -> Result<String, String> {
        self.check_audio(wav.len())?;
        let mut file = NamedTempFile::new_in(self.root.path()).map_err(|e| e.to_string())?;
        file.write_all(wav)
            .and_then(|()| file.as_file().sync_all())
            .map_err(|e| e.to_string())?;
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.media.insert(
            id.clone(),
            Media {
                bytes: wav.len(),
                provenance: None,
                file,
                waveform: None,
                asset,
                leases: Default::default(),
                retained: true,
                normalized_source: None,
            },
        );
        Ok(id)
    }
    fn check_staging(&self, bytes: usize) -> Result<(), String> {
        let used: usize = self
            .media
            .values()
            .filter(|m| m.provenance.is_some())
            .map(|m| m.bytes)
            .sum();
        if bytes > STAGED_BYTES.saturating_sub(used + self.recording_bytes().unwrap_or(0)) {
            return Err("staging budget exceeded".into());
        }
        Ok(())
    }
    pub fn stage(&mut self, wav: &[u8], provenance: Provenance) -> Result<String, String> {
        self.check_staging(wav.len())?;
        let id = self.audio(wav, None)?;
        self.media.get_mut(&id).ok_or("unknown audio")?.provenance = Some(provenance);
        Ok(id)
    }
    pub fn input(&self, audio: &str) -> Result<Provenance, String> {
        self.media
            .get(audio)
            .filter(|m| m.retained)
            .and_then(|m| m.provenance)
            .ok_or_else(|| "unknown reference".into())
    }
    pub fn add_reference(
        &mut self,
        candidate: VoiceCandidate,
        provenance: Provenance,
    ) -> Result<CandidateView, String> {
        let view = self.add(candidate)?;
        self.candidates
            .get_mut(&view.id)
            .ok_or("unknown candidate")?
            .provenance = Some(provenance);
        Ok(view)
    }
    pub fn provenance(&self, id: &str) -> Option<Provenance> {
        self.candidates
            .get(id)
            .and_then(|candidate| candidate.provenance)
    }
    pub fn read_media_bytes(&self, id: &str) -> Result<Vec<u8>, String> {
        let mut file = self
            .media
            .get(id)
            .ok_or("unknown audio")?
            .file
            .reopen()
            .map_err(|_| "read_failed")?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).map_err(|_| "read_failed")?;
        Ok(bytes)
    }
    pub fn playback_lease(&mut self, id: &str, playing: bool, lease: String) -> Result<(), String> {
        let media = self.media.get_mut(id).ok_or("unknown audio")?;
        if lease.is_empty() || lease.len() > 64 {
            return Err("invalid playback lease".into());
        }
        if playing {
            if !media.retained && media.provenance.is_some() {
                return Err("reference released".into());
            }
            media.leases.insert(lease);
        } else {
            media.leases.remove(&lease);
        }
        if media.leases.is_empty() && !media.retained {
            self.media.remove(id);
        }
        Ok(())
    }

    pub fn release_media(&mut self, id: &str) -> Result<(), String> {
        let Some(media) = self.media.get_mut(id) else {
            return Ok(());
        };
        media.retained = false;
        if media.leases.is_empty() {
            self.media.remove(id);
        }
        Ok(())
    }
    pub fn save(
        &mut self,
        id: &str,
        library: &VoiceLibrary,
    ) -> Result<super::super::LibraryVoice, String> {
        if id.starts_with("review-") {
            return Err("review-only candidate".into());
        }
        let candidate = self.candidates.get_mut(id).ok_or("unknown candidate")?;
        if let Some(id) = &candidate.view.saved_id {
            return library
                .get(id)
                .map(|a| (&a).into())
                .map_err(|e| e.to_string());
        }
        // Library entry requires a description; designed voices carry one by
        // construction, reference recordings collect it in the creation flow.
        if candidate
            .reference
            .asset()
            .description()
            .is_none_or(|text| text.trim().is_empty())
        {
            return Err("voice description is required".into());
        }
        let asset = library
            .save_candidate(&candidate.reference)
            .map_err(|e| e.to_string())?;
        candidate.view.saved_id = Some(asset.id().into());
        Ok((&asset).into())
    }
    pub fn discard(&mut self, id: &str) -> Result<(), String> {
        let candidate = self.candidates.get(id).ok_or("unknown candidate")?;
        if self
            .media
            .get(&candidate.view.audio)
            .is_some_and(|m| !m.leases.is_empty())
            || Arc::strong_count(&candidate.reference) != 1
        {
            return Err("candidate is busy".into());
        }
        self.media.remove(&candidate.view.audio);
        self.candidates.remove(id);
        Ok(())
    }
    pub fn asset_busy(&self, id: &str) -> bool {
        self.media
            .values()
            .any(|m| m.asset.as_deref() == Some(id) && !m.leases.is_empty())
    }
}

pub(super) fn recover(
    cache: &std::path::Path,
    grace: std::time::Duration,
) -> std::io::Result<usize> {
    match std::fs::symlink_metadata(cache) {
        Ok(metadata) if metadata.is_dir() => (),
        Ok(_) => return Err(std::io::Error::other("voice cache is not a directory")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(error) => return Err(error),
    }
    let mut removed = 0;
    for entry in std::fs::read_dir(cache)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|name| name.strip_prefix("session-")) else {
            continue;
        };
        if !entry.file_type()?.is_dir()
            || suffix.len() != 6
            || !suffix.bytes().all(|b| b.is_ascii_alphanumeric())
        {
            continue;
        }
        let stale = entry
            .metadata()?
            .modified()?
            .elapsed()
            .is_ok_and(|age| age > grace);
        if !stale {
            continue;
        }
        let lease_path = entry.path().join(".lease");
        if std::fs::symlink_metadata(&lease_path).is_ok_and(|metadata| metadata.is_file())
            && let Ok(lease) = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&lease_path)
            && lease.try_lock().is_ok()
        {
            std::fs::remove_dir_all(entry.path())?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    pub(in crate::voices::studio) fn candidate(id: &str) -> VoiceCandidate {
        candidate_inner(id, Some("清晰的女声，语速适中"))
    }
    fn candidate_inner(id: &str, described: Option<&str>) -> VoiceCandidate {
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
        for _ in 0..2400 {
            writer.write_sample(100i16).unwrap();
        }
        writer.finalize().unwrap();
        VoiceCandidate::new(
            id,
            "参考声音",
            bytes.into_inner(),
            "准确转写",
            described,
            talechime::VoiceSource::Imported,
        )
        .unwrap()
    }
    pub(in crate::voices::studio) fn plain_candidate(id: &str) -> VoiceCandidate {
        candidate_inner(id, None)
    }
    pub(in crate::voices::studio) fn described_candidate(id: &str) -> VoiceCandidate {
        candidate_inner(id, Some("清晰的女声，语速适中"))
    }
    #[test]
    fn recording_holds_staging_bytes_until_finished_or_abandoned() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().into()).unwrap();
        let file = Provenance {
            input: Input::File,
            processed: false,
        };
        let id = store.stage(&[1], file).unwrap();
        store.media.get_mut(&id).unwrap().bytes = STAGED_BYTES - 8;
        let owner = Arc::new(());
        assert!(store.reserve_recording(Arc::downgrade(&owner), 9).is_err());
        let startup = Arc::downgrade(&owner);
        store.reserve_recording(startup.clone(), 8).unwrap();
        assert!(store.stage(&[1], file).is_err());
        let next = Arc::new(());
        assert!(store.reserve_recording(Arc::downgrade(&next), 1).is_err());
        drop(owner);
        // A device returning after startup timed out cannot reclaim the budget.
        assert!(store.reserve_recording(startup, 8).is_err());
        store.reserve_recording(Arc::downgrade(&next), 8).unwrap();
        let audio = store.stage_recording(next, &[2; 8]).unwrap();
        assert_eq!(store.input(&audio).unwrap().input, Input::Mic);
        assert!(store.stage(&[1], file).is_err());
        store.release_media(&audio).unwrap();
        assert!(store.stage(&[1; 8], file).is_ok());
    }
    #[test]
    fn recording_keeps_last_media_slot_even_against_generated_audio() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().into()).unwrap();
        for _ in 1..MEDIA_LIMIT {
            store.audio(&[1], None).unwrap();
        }
        let owner = Arc::new(());
        store.reserve_recording(Arc::downgrade(&owner), 8).unwrap();
        assert!(store.audio(&[1], None).is_err());
        drop(owner);
        let last = store.audio(&[1], None).unwrap();
        let next = Arc::new(());
        assert!(store.reserve_recording(Arc::downgrade(&next), 8).is_err());
        store.release_media(&last).unwrap();
        store.reserve_recording(Arc::downgrade(&next), 8).unwrap();
        store.stage_recording(next, &[2; 8]).unwrap();
        assert_eq!(store.media.len(), MEDIA_LIMIT);
    }
    #[test]
    fn released_recordings_hold_the_budget_only_for_existing_players() {
        let temp = tempfile::tempdir().unwrap();
        let mut store = Store::new(temp.path().into()).unwrap();
        let provenance = Provenance {
            input: Input::File,
            processed: false,
        };
        let id = store.stage(&[1], provenance).unwrap();
        // Simulate the byte ceiling without allocating a quarter GiB.
        store.media.get_mut(&id).unwrap().bytes = STAGED_BYTES;
        store.playback_lease(&id, true, "a".into()).unwrap();
        store.playback_lease(&id, true, "b".into()).unwrap();
        store.release_media(&id).unwrap();
        assert!(store.input(&id).is_err());
        assert!(store.playback_lease(&id, true, "new".into()).is_err());
        store.playback_lease(&id, false, "b".into()).unwrap();
        assert!(store.stage(&[2], provenance).is_err());
        store.playback_lease(&id, false, "a".into()).unwrap();
        assert!(!store.media.contains_key(&id));
        assert!(store.stage(&[2], provenance).is_ok());
    }
    #[test]
    fn generated_media_cannot_be_used_as_an_import_handle() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(root.path().join("cache")).unwrap();
        let clip = candidate("from-mic");
        let output = store.audio(clip.wav(), None).unwrap();
        assert!(store.input(&output).is_err());
        let source = Provenance {
            input: Input::Mic,
            processed: true,
        };
        let sample = store.stage(clip.wav(), source).unwrap();
        let view = store
            .add_reference(clip, store.input(&sample).unwrap())
            .unwrap();
        store.release_media(&sample).unwrap();
        assert_eq!(store.provenance(&view.id), Some(source));
        assert!(store.input(&view.audio).is_err());
    }
    #[test]
    fn save_replay_and_busy_discard_preserve_validated_candidate() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(root.path().join("cache")).unwrap();
        let library = VoiceLibrary::open(root.path().join("library")).unwrap();
        let view = store.add(candidate("candidate-one")).unwrap();
        assert!(library.list().unwrap().is_empty());
        let held = store.reference(&view.id).unwrap();
        assert!(store.discard(&view.id).is_err());
        drop(held);
        store
            .media
            .get_mut(&view.audio)
            .unwrap()
            .leases
            .insert("test".into());
        assert!(store.discard(&view.id).is_err());
        store.media.get_mut(&view.audio).unwrap().leases.clear();
        assert!(!store.already_saved(&view.id));
        assert_eq!(store.save_path(&view.id), "direct");
        let output = store.audio(&[0; 8], None).unwrap();
        assert!(store.mark_played("missing", &output).is_err());
        assert!(store.mark_played(&view.id, &output).is_err());
        store
            .playback_lease(&view.audio, true, "original".into())
            .unwrap();
        assert!(store.mark_played(&view.id, &output).is_err());
        store
            .playback_lease(&view.audio, false, "original".into())
            .unwrap();
        store
            .playback_lease(&output, true, "playing".into())
            .unwrap();
        store.mark_played(&view.id, &output).unwrap();
        store.mark_played(&view.id, &output).unwrap();
        store
            .playback_lease(&output, false, "playing".into())
            .unwrap();
        store.release_media(&output).unwrap();
        assert_eq!(store.save_path(&view.id), "previewed");
        assert_eq!(
            store.save(&view.id, &library).unwrap().id,
            store.save(&view.id, &library).unwrap().id
        );
        assert_eq!(library.list().unwrap().len(), 1);
        assert!(store.already_saved(&view.id));
        store.discard(&view.id).unwrap();
        assert!(store.media.is_empty());
        assert_eq!(library.list().unwrap().len(), 1);
    }
    #[test]
    fn budget_failure_does_not_remove_old_candidates() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(root.path().into()).unwrap();
        for index in 0..8 {
            store.add(candidate(&format!("voice-{index}"))).unwrap();
        }
        assert!(store.add(candidate("overflow")).is_err());
        assert_eq!(store.candidates().len(), 8);
    }
    #[test]
    fn failed_save_keeps_candidate_and_existing_files() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(root.path().join("cache")).unwrap();
        let view = store.add(candidate("voice-one")).unwrap();
        let blocked = root.path().join("blocked");
        let library = VoiceLibrary::open(&blocked).unwrap();
        std::fs::write(&blocked, b"keep").unwrap();
        assert!(store.save(&view.id, &library).is_err());
        assert!(store.candidates()[0].saved_id.is_none());
        assert_eq!(std::fs::read(blocked).unwrap(), b"keep");
    }
    #[test]
    fn recovery_keeps_active_sessions_and_unrelated_files() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::new(root.path().into()).unwrap();
        let cache = root.path().join("voice-studio");
        let stale = cache.join("session-orphan");
        std::fs::create_dir_all(&stale).unwrap();
        std::fs::write(stale.join(".lease"), b"").unwrap();
        let unrelated = cache.join("user-file");
        std::fs::write(&unrelated, b"keep").unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.path(), cache.join("session-link01")).unwrap();
            let linked_lease = cache.join("session-linked");
            std::fs::create_dir(&linked_lease).unwrap();
            std::os::unix::fs::symlink(&unrelated, linked_lease.join(".lease")).unwrap();
        }
        assert_eq!(recover(&cache, std::time::Duration::ZERO).unwrap(), 1);
        assert!(store.root.path().exists());
        assert!(!stale.exists());
        assert_eq!(std::fs::read(unrelated).unwrap(), b"keep");
        #[cfg(unix)]
        assert!(cache.join("session-linked").exists());
    }

    #[cfg(unix)]
    #[test]
    fn recovery_refuses_a_symlinked_cache_directory() {
        let root = tempfile::tempdir().unwrap();
        let other = root.path().join("other");
        std::fs::create_dir(&other).unwrap();
        std::fs::write(other.join("keep"), b"user data").unwrap();
        let link = root.path().join("voice-studio");
        std::os::unix::fs::symlink(&other, &link).unwrap();
        assert!(recover(&link, std::time::Duration::ZERO).is_err());
        assert_eq!(std::fs::read(other.join("keep")).unwrap(), b"user data");
    }

    #[test]
    fn save_rejects_candidates_without_description() {
        let root = tempfile::tempdir().unwrap();
        let mut store = Store::new(root.path().join("cache")).unwrap();
        let library = VoiceLibrary::open(root.path().join("library")).unwrap();
        let view = store.add(plain_candidate("plain")).unwrap();
        let error = store.save(&view.id, &library).unwrap_err();
        assert_eq!(error, "voice description is required");
        assert!(library.list().unwrap().is_empty());
        let described = store.add(described_candidate("described")).unwrap();
        let saved = store.save(&described.id, &library).unwrap();
        assert!(saved.description.is_some());
    }
}
