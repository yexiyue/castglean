//! The host owns transport and cache resolution. This manifest pins the bytes
//! the classifier accepts, regardless of the local blob names.
use std::{
    fs::{self, File},
    io::{self, Read},
    path::Path,
};

use sha2::{Digest, Sha256};

use crate::Error;

/// Hugging Face repository supplying the local snapshot.
pub const MODEL_ID: &str = "liudev/roberta-multilabel-28-3-classes";
/// Pinned upstream revision for weights, vocabulary, label order and thresholds.
pub const REVISION: &str = "aa4b9cec80d21619fa17e6e9eafd8cdb1b7dd10c";

/// One required resource in the pinned snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ModelFile {
    /// Repository-relative filename, independent of the cached blob name.
    pub name: &'static str,
    /// Expected byte length.
    pub size: u64,
    /// Lowercase hexadecimal SHA-256 of the file contents.
    pub sha256: &'static str,
}

/// Resources in [crate::Classifier::load_files] order.
pub const FILES: [ModelFile; 3] = [
    ModelFile {
        name: "config.json",
        size: 2_296,
        sha256: "e534737beab64618bf2e89164d99408a1779c4287788bd033b6269c367cfb198",
    },
    ModelFile {
        name: "tokenizer.json",
        size: 439_125,
        sha256: "48cea5d44424912a6fd1ea647bf4fe50b55ab8b1e5879c3275f80e339e8fae26",
    },
    ModelFile {
        name: "model.safetensors",
        size: 409_189_420,
        sha256: "e6a772bae8a853ea0a8d40e3382ce93c55c7817eaed983b96ad20b1ed42bfade",
    },
];

impl ModelFile {
    fn open(&self, path: &Path) -> io::Result<Option<io::Take<File>>> {
        let meta = fs::metadata(path)?;
        if !meta.is_file() || meta.len() != self.size {
            return Ok(None);
        }
        // Bound reads even if another process changes the file during lookup.
        Ok(Some(File::open(path)?.take(self.size.saturating_add(1))))
    }

    /// Stream a local file for offline inventory. Missing or corrupt files
    /// return false. Other I/O failures are reported to the caller.
    pub fn verified(&self, path: &Path) -> io::Result<bool> {
        let mut file = match self.open(path) {
            Ok(Some(file)) => file,
            Ok(None) => return Ok(false),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(e) => return Err(e),
        };
        let mut hash = Sha256::new();
        let len = io::copy(&mut file, &mut hash)?;
        Ok(len == self.size && format!("{:x}", hash.finalize()) == self.sha256)
    }

    // Always verify the exact buffer passed to the model, even after inventory.
    pub(crate) fn read(&self, path: &Path) -> Result<Vec<u8>, Error> {
        let io_error = |e| Error::Read(self.name, e);
        let mut file = self
            .open(path)
            .map_err(io_error)?
            .ok_or(Error::Resource(self.name))?;
        let mut bytes = Vec::with_capacity(self.size as usize + 1);
        file.read_to_end(&mut bytes).map_err(io_error)?;
        if bytes.len() as u64 != self.size || format!("{:x}", Sha256::digest(&bytes)) != self.sha256
        {
            return Err(Error::Resource(self.name));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn inventory_and_loading_reject_same_size_corruption() {
        let blob =
            std::env::temp_dir().join(format!("castglean-emotion-{}-blob", std::process::id()));
        let file = ModelFile {
            name: "sample",
            size: 3,
            sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        File::create_new(&blob).unwrap().write_all(b"abc").unwrap();
        assert!(file.verified(&blob).unwrap());
        assert_eq!(file.read(&blob).unwrap(), b"abc");

        for bad in [b"abd".as_slice(), b"ab", b"abcd"] {
            fs::write(&blob, bad).unwrap();
            assert!(!file.verified(&blob).unwrap());
            assert!(matches!(file.read(&blob), Err(Error::Resource("sample"))));
        }
        fs::remove_file(&blob).unwrap();
        assert!(!file.verified(&blob).unwrap());
        assert!(matches!(file.read(&blob), Err(Error::Read("sample", _))));
    }
}
