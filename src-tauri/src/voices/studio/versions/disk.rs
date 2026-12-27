use super::*;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use talechime::VoiceLibrary;

fn hash(input: &[u8]) -> String {
    format!("{:x}", Sha256::digest(input))
}
fn folder(library: &VoiceLibrary, id: &str) -> PathBuf {
    library
        .root()
        .with_file_name("clone-references-v1")
        .join(hash(id.as_bytes()))
}
fn snapshot_id(id: &str, version: &str) -> String {
    format!("ref-{}", &hash(format!("{id}/{version}").as_bytes())[..56])
}
fn checked_dir(path: &Path, create: bool) -> Result<bool, String> {
    if create {
        fs::create_dir_all(path).map_err(|_| MISSING)?;
    }
    match path.symlink_metadata() {
        Ok(m) if m.is_dir() => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        _ => Err(MISSING.into()),
    }
}
fn snapshots(library: &VoiceLibrary, id: &str, create: bool) -> Result<VoiceLibrary, String> {
    let root = folder(library, id);
    for dir in [
        root.parent().ok_or(MISSING)?,
        root.as_path(),
        &root.join("snapshots"),
    ] {
        if !checked_dir(dir, create)? {
            return Err(MISSING.into());
        }
    }
    VoiceLibrary::open(root.join("snapshots")).map_err(|_| MISSING.into())
}
pub(super) fn location(
    library: &VoiceLibrary,
    id: &str,
    version: &str,
) -> Result<(VoiceLibrary, String), String> {
    if !digest(version) || id.parse::<talechime::VoiceId>().is_err() {
        return Err(MISSING.into());
    }
    let anchor = library.get(id).map_err(|_| MISSING)?;
    if anchor.fingerprint() == version {
        Ok((library.clone(), id.to_owned()))
    } else {
        Ok((snapshots(library, id, false)?, snapshot_id(id, version)))
    }
}
/// Historical execution verifies the pinned bytes, without relying on a mutable manifest.
pub(crate) fn load(
    library: &VoiceLibrary,
    id: &str,
    fingerprint: &str,
) -> Result<VoiceCandidate, String> {
    if !digest(fingerprint) || id.parse::<talechime::VoiceId>().is_err() {
        return Err(MISSING.into());
    }
    // The immutable recording is addressed independently of the mutable anchor.
    if let Ok(pool) = snapshots(library, id, false)
        && let Ok(candidate) = pool.load_reference(&snapshot_id(id, fingerprint), fingerprint)
    {
        return Ok(candidate);
    }
    library
        .load_reference(id, fingerprint)
        .map_err(|_| MISSING.into())
}
fn lock(root: &Path) -> Result<fs::File, String> {
    checked_dir(root.parent().ok_or(MISSING)?, true)?;
    checked_dir(root, true)?;
    let file = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(root.join(".lock"))
        .map_err(|_| MISSING)?;
    file.try_lock().map_err(|_| BUSY)?;
    Ok(file)
}
fn has_snapshots(root: &Path) -> Result<bool, String> {
    let dir = root.join("snapshots");
    if checked_dir(&dir, false)? {
        for entry in fs::read_dir(dir).map_err(|_| MISSING)? {
            if entry
                .map_err(|_| MISSING)?
                .file_name()
                .to_string_lossy()
                .starts_with("ref-")
            {
                return Ok(true);
            }
        }
    }
    Ok(false)
}
fn file_metadata(path: &Path) -> Result<Option<fs::Metadata>, String> {
    match path.symlink_metadata() {
        Ok(meta) if meta.is_file() => Ok(Some(meta)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        _ => Err(MISSING.into()),
    }
}
pub(super) fn read(library: &VoiceLibrary, anchor: &VoiceAsset) -> Result<Manifest, String> {
    let root = folder(library, anchor.id());
    let path = root.join("manifest.json");
    let meta = if checked_dir(root.parent().ok_or(MISSING)?, false)? && checked_dir(&root, false)? {
        file_metadata(&path)?
    } else {
        None
    };
    let Some(meta) = meta else {
        // Older writers could publish without a marker. Their snapshots are
        // indistinguishable from an interrupted first addition.
        if file_metadata(&root.join(".published"))?.is_some() || has_snapshots(&root)? {
            return Err(MISSING.into());
        }
        let version = ReferenceVersion::from_asset(anchor);
        return Ok(Manifest {
            schema: 1,
            voice: anchor.id().into(),
            set: ReferenceSet {
                revision: 0,
                anchor: version.id.clone(),
                default_version: version.id.clone(),
                versions: vec![version],
                mappings: vec![],
            },
            receipts: BTreeMap::new(),
            confirmed_at: BTreeMap::new(),
        });
    };
    if meta.len() > 2_097_152 {
        return Err(MISSING.into());
    }
    let mut buf = vec![];
    fs::File::open(path)
        .map_err(|_| MISSING)?
        .take(2_097_153)
        .read_to_end(&mut buf)
        .map_err(|_| MISSING)?;
    let mut data: Manifest = serde_json::from_slice(&buf).map_err(|_| MISSING)?;
    if data.schema != 1
        || data.voice != anchor.id()
        || data.set.anchor != anchor.fingerprint()
        || data.set.revision == 0
    {
        return Err(CONFLICT.into());
    }
    data.set.validate()?;
    if data
        .set
        .versions
        .iter()
        .any(|row| row.confirmed != data.confirmed_at.contains_key(&row.id))
    {
        return Err(MISSING.into());
    }
    let pool = snapshots(library, anchor.id(), false).ok();
    for v in &mut data.set.versions {
        let verified = if v.id == data.set.anchor {
            Some(anchor.clone())
        } else {
            pool.as_ref()
                .and_then(|p| p.get(&snapshot_id(anchor.id(), &v.id)).ok())
        };
        v.available = verified.is_some_and(|a| {
            a.fingerprint() == v.id
                && a.transcript() == v.transcript
                && a.wav_bytes() == u64::from(v.bytes)
                && (a.duration_seconds() - v.duration).abs() < 0.000001
        });
    }
    Ok(data)
}
fn publish(root: &Path, data: &Manifest) -> Result<(), String> {
    let bytes = serde_json::to_vec(data).map_err(|_| MISSING)?;
    if bytes.len() > 2_097_152 {
        return Err("limit".into());
    }
    let mut tmp = tempfile::Builder::new()
        .prefix(".manifest-")
        .tempfile_in(root)
        .map_err(|_| MISSING)?;
    tmp.write_all(&bytes).map_err(|_| MISSING)?;
    tmp.as_file().sync_all().map_err(|_| MISSING)?;
    // The manifest rename is the commit point. Never report a marker failure
    // after it, since the caller rolls back the newly created snapshot on error.
    let marker = root.join(".published");
    let create_marker = file_metadata(&marker)?.is_none();
    if create_marker {
        let file = fs::File::create_new(&marker).map_err(|_| MISSING)?;
        let sync = file.sync_all();
        #[cfg(unix)]
        let sync = sync.and_then(|_| fs::File::open(root)?.sync_all());
        if sync.is_err() {
            drop(file);
            let _ = fs::remove_file(&marker);
            return Err(MISSING.into());
        }
    }
    if tmp.persist(root.join("manifest.json")).is_err() {
        if create_marker && data.set.revision == 1 {
            let _ = fs::remove_file(&marker);
        }
        return Err(MISSING.into());
    }
    #[cfg(unix)]
    let _ = fs::File::open(root).and_then(|d| d.sync_all());
    Ok(())
}
fn recover_locked(library: &VoiceLibrary, id: &str, set: &ReferenceSet) {
    let root = folder(library, id);
    if let Ok(files) = fs::read_dir(&root) {
        for file in files.flatten() {
            if file.file_name().to_string_lossy().starts_with(".manifest-")
                && file.file_type().is_ok_and(|t| t.is_file())
            {
                let _ = fs::remove_file(file.path());
            }
        }
    }
    if set.revision > 0
        && let Ok(pool) = snapshots(library, id, false)
        && let Ok(inventory) = pool.inventory()
    {
        for a in inventory.assets {
            if a.id() == snapshot_id(id, a.fingerprint()) && set.get(a.fingerprint()).is_err() {
                let _ = pool.remove(a.id());
            }
        }
    }
}
pub(super) fn recover(library: &VoiceLibrary, anchor: &VoiceAsset) {
    let dir = folder(library, anchor.id());
    if dir.is_dir()
        && let Ok(_lock) = lock(&dir)
        && let Ok(current) = read(library, anchor)
    {
        recover_locked(library, anchor.id(), &current.set)
    }
}
pub(super) fn update(
    library: &VoiceLibrary,
    anchor: &VoiceAsset,
    expected: u32,
    key: &str,
    edit: &ReferenceEdit,
    evidence: impl FnOnce() -> Result<Option<Evidence>, String>,
) -> Result<(ReferenceSet, bool), String> {
    uuid::Uuid::parse_str(key).map_err(|_| CONFLICT)?;
    let root = folder(library, anchor.id());
    let _guard = lock(&root)?;
    let mut data = read(library, anchor)?;
    if library.get(anchor.id()).map_err(|_| MISSING)?.fingerprint() != anchor.fingerprint() {
        return Err(CONFLICT.into());
    }
    let request = hash(&serde_json::to_vec(&(expected, edit)).map_err(|_| CONFLICT)?);
    if let Some(previous) = data.receipts.get(key) {
        return if previous == &request {
            Ok((data.set, false))
        } else {
            Err(CONFLICT.into())
        };
    }
    if data.set.revision != expected {
        return Err(CONFLICT.into());
    }
    let proof = evidence()?;
    let previous = data.set.clone();
    data.set.change(edit, proof.as_ref())?;
    data.receipts.insert(key.into(), request);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    match edit {
        ReferenceEdit::Confirm { version, .. } => {
            data.confirmed_at.insert(version.clone(), now);
        }
        ReferenceEdit::Delete { version } => {
            data.confirmed_at.remove(version);
        }
        ReferenceEdit::Add { .. } => {
            if let Some(last) = data.set.versions.last_mut() {
                last.created_at = now as f64
            }
        }
        _ => {}
    }
    recover_locked(library, anchor.id(), &previous);
    if let ReferenceEdit::Add { .. } = edit {
        let e = proof.as_ref().ok_or(MISSING)?;
        let candidate = &e.candidate;
        let a = candidate.asset();
        let pool = snapshots(library, anchor.id(), true)?;
        let id = snapshot_id(anchor.id(), a.fingerprint());
        let row = data.set.get(a.fingerprint())?;
        pool.create(
            &id,
            &row.label,
            candidate.wav(),
            a.transcript(),
            a.description(),
            talechime::VoiceSource::Imported,
        )
        .map_err(|_| MISSING)?;
        let result = pool
            .load_reference(&id, a.fingerprint())
            .map_err(|_| MISSING.to_owned())
            .and_then(|_| publish(&root, &data));
        if let Err(err) = result {
            let _ = pool.remove(&id);
            return Err(err);
        }
    } else {
        publish(&root, &data)?;
    }
    if matches!(edit, ReferenceEdit::Delete { .. }) {
        recover_locked(library, anchor.id(), &data.set)
    }
    Ok((data.set, true))
}

pub(in crate::voices::studio) fn remove_anchor(
    library: &VoiceLibrary,
    id: &str,
) -> Result<(), String> {
    let dir = folder(library, id);
    if !dir.try_exists().map_err(|_| MISSING)? {
        return library.remove(id).map_err(|_| MISSING.into());
    }
    let guard = lock(&dir)?;
    library.remove(id).map_err(|_| MISSING)?;
    drop(guard);
    fs::remove_dir_all(dir).map_err(|_| MISSING.into())
}
