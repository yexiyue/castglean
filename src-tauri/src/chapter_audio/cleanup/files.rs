//! Only touch issued, private WAV files. Unknown directory entries never
//! participate in deletion, even when they appear after confirmation.
use super::{ChapterAudioState, Error, catalog::Recording};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Debug, PartialEq, Eq)]
struct Stamp {
    bytes: u64,
    modified: SystemTime,
    #[cfg(unix)]
    inode: (u64, u64),
}

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Take {
    pub row: Recording,
    path: PathBuf,
    files: BTreeMap<String, Stamp>,
}

fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| ordinary(&m) && m.is_dir())
}

fn stamp(path: &Path) -> Option<(Stamp, bool)> {
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    let meta = fs::symlink_metadata(path).ok()?;
    if !ordinary(&meta) || !meta.is_file() {
        return None;
    }
    #[cfg(unix)]
    let private = meta.nlink() == 1;
    #[cfg(not(unix))]
    let private = true;
    Some((
        Stamp {
            bytes: meta.len(),
            modified: meta.modified().ok()?,
            #[cfg(unix)]
            inode: (meta.dev(), meta.ino()),
        },
        private,
    ))
}

#[derive(Default)]
pub(super) struct Inventory {
    #[cfg(unix)]
    shared: std::collections::HashSet<(u64, u64)>,
}

impl Inventory {
    pub(super) fn inspect(
        &mut self,
        state: &ChapterAudioState,
        row: Recording,
    ) -> Option<(u64, Option<Take>)> {
        if uuid::Uuid::parse_str(&row.id).ok()?.to_string() != row.id {
            return None;
        }
        let path = state.run_dir(&row.id);
        if !directory(path.parent()?) || !directory(&path) {
            return None;
        }
        let units: Vec<(u32, String)> = serde_json::from_str(&row.units).ok()?;
        let mut valid = !units.is_empty();
        let mut files = BTreeMap::new();
        let mut bytes = 0;
        let paths = units
            .into_iter()
            .map(|(index, id)| (state.unit_path(&row.id, index), id))
            .chain(
                row.final_media_id
                    .iter()
                    .map(|id| (state.final_path(&row.id), id.clone())),
            );
        for (file, media) in paths {
            let Some((identity, private)) = stamp(&file) else {
                valid = false;
                continue;
            };
            // Derived recordings can share a physical file with their source.
            #[cfg(unix)]
            let count = private || self.shared.insert(identity.inode);
            #[cfg(not(unix))]
            let count = true;
            if count {
                bytes += identity.bytes;
            }
            valid &= private && state.media_path(&media).as_ref() == Some(&file);
            files.insert(file.file_name()?.to_str()?.to_owned(), identity);
        }
        let take = Take { row, path, files };
        Some((
            bytes,
            (valid && take.exact_entries(&take.path)).then_some(take),
        ))
    }
}

impl Take {
    fn exact_entries(&self, path: &Path) -> bool {
        let Ok(entries) = fs::read_dir(path) else {
            return false;
        };
        let mut count = 0;
        for entry in entries {
            let Ok(entry) = entry else {
                return false;
            };
            if !entry
                .file_name()
                .to_str()
                .is_some_and(|n| self.files.contains_key(n))
            {
                return false;
            }
            count += 1;
        }
        count == self.files.len()
    }

    fn unchanged(&self, path: &Path) -> bool {
        directory(path)
            && self.exact_entries(path)
            && self.files.iter().all(|(name, expected)| {
                stamp(&path.join(name)).is_some_and(|(s, private)| private && s == *expected)
            })
    }
}

// A failed SQL write restores the directories. After commit remove only the
// revalidated files, never recursively remove a directory.
#[derive(Default)]
pub(super) struct Staged {
    moved: Vec<(Take, PathBuf)>,
    committed: bool,
}

impl Staged {
    pub(super) fn move_aside(&mut self, take: Take) -> Result<(), Error> {
        let root = take.path.parent().ok_or(Error::InvalidData)?;
        if !directory(root) || !take.unchanged(&take.path) {
            return Err(Error::Conflict);
        }
        let dest = root.join(format!(".cleanup-{}-{}", take.row.id, uuid::Uuid::new_v4()));
        fs::rename(&take.path, &dest).map_err(|_| Error::WriteFailed)?;
        self.moved.push((take, dest));
        Ok(())
    }

    pub(super) fn finish(mut self) -> u32 {
        self.committed = true;
        let mut failed = 0;
        for (take, path) in &self.moved {
            if !path.parent().is_some_and(directory)
                || !take.unchanged(path)
                || take
                    .files
                    .keys()
                    .any(|name| fs::remove_file(path.join(name)).is_err())
                || fs::remove_dir(path).is_err()
            {
                failed += 1;
            }
        }
        failed
    }
}

impl Drop for Staged {
    fn drop(&mut self) {
        if !self.committed {
            for (take, path) in &self.moved {
                if !matches!(take.path.try_exists(), Ok(false))
                    || fs::rename(path, &take.path).is_err()
                {
                    tracing::error!(run_id=%take.row.id,"failed to restore staged recording");
                }
            }
        }
    }
}
