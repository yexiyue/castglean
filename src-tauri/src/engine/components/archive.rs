//! Materialize only runtime assets from pinned vendor archives. No installer scripts.
use super::{Job, catalog::Asset};
use anyhow::{Context, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
};

fn destination(key: &str, name: &str, asset: &Asset) -> Option<PathBuf> {
    let base = name.rsplit('/').next()?;
    if !asset.files.is_empty() {
        return asset
            .files
            .contains_key(name)
            .then(|| Path::new("bin").join(name));
    }
    if base.to_ascii_lowercase().starts_with("license") {
        return Some(Path::new("licenses").join(key).join(name));
    }
    if let Some(file) = name.strip_prefix("_rocm_sdk_libraries/") {
        if key.starts_with("device-")
            && (file.starts_with("bin/rocblas/library/")
                || file.starts_with("bin/hipblaslt/library/")
                || file.starts_with(".kpack/blas_lib_"))
        {
            return Some(file.into());
        }
        if key == "libraries"
            && matches!(
                base,
                "rocblas.dll" | "libhipblaslt.dll" | "libtensilelite-host.dll" | "origami.dll"
            )
        {
            return Some(Path::new("bin").join(base));
        }
        return None;
    }
    let keep = match key {
        "core" => matches!(
            base,
            "amdhip64_7.dll"
                | "amd_comgr.dll"
                | "rocm_kpack.dll"
                | "hiprtc0717.dll"
                | "hiprtc-builtins0717.dll"
        ),
        "cuda_cudart" => base == "cudart64_13.dll",
        "cuda_nvrtc" => matches!(base, "nvrtc64_130_0.dll" | "nvrtc-builtins64_130.dll"),
        "libcublas" => matches!(base, "cublas64_13.dll" | "cublasLt64_13.dll"),
        "libcurand" => base == "curand64_10.dll",
        "cudnn" => base.starts_with("cudnn") && base.ends_with("64_9.dll"),
        _ => false,
    };
    (keep && name.contains("/bin/")).then(|| Path::new("bin").join(base))
}

pub(super) fn verified_workers(root: &Path, asset: &Asset) -> bool {
    asset.files.iter().all(|(name, expected)| {
        let Ok(mut file) = fs::File::open(root.join("bin").join(name)) else {
            return false;
        };
        let mut digest = Sha256::new();
        std::io::copy(&mut file, &mut digest).is_ok()
            && format!("{:x}", digest.finalize()) == *expected
    })
}

pub(super) fn extract(
    key: &str,
    asset: &Asset,
    source: impl Read + Seek,
    root: &Path,
    job: &Job,
) -> anyhow::Result<()> {
    let mut archive = zip::ZipArchive::new(source)?;
    let mut found = 0;
    let mut inventory = Inventory::new();
    let mut buffer = vec![0; 256 * 1024];
    let mut budget = 4u64 << 30;
    for i in 0..archive.len() {
        job.check()?;
        let mut file = archive.by_index(i)?;
        if file.is_dir() {
            continue;
        }
        let name = file.name()?.into_owned();
        ensure!(
            file.is_file()
                && file.enclosed_name().is_some()
                && !name.contains([':', '\\'])
                && !name.split('/').any(|s| matches!(s, "." | ".." | ""))
        );
        let Some(relative) = destination(key, &name, asset) else {
            continue;
        };
        budget = budget.checked_sub(file.size()).context("expanded size")?;
        let target = root.join(relative);
        fs::create_dir_all(target.parent().context("path")?)?;
        let mut out = fs::File::create_new(&target)?;
        let mut digest = Sha256::new();
        let mut remaining = file.size();
        while remaining > 0 {
            job.check()?;
            let n = remaining.min(buffer.len() as u64) as usize;
            file.read_exact(&mut buffer[..n])?;
            out.write_all(&buffer[..n])?;
            digest.update(&buffer[..n]);
            remaining -= n as u64;
        }
        ensure!(file.read(&mut [0])? == 0);
        if !asset.sha256.is_empty() {
            inventory.insert(name, format!("{:x}", digest.finalize()));
        }
        found += 1;
    }
    ensure!(verified_workers(root, asset));
    ensure!(found > 0 && (asset.files.is_empty() || found == asset.files.len()));
    if !inventory.is_empty() {
        fs::create_dir_all(root.join("receipts"))?;
        fs::write(receipt(root, asset), serde_json::to_vec(&inventory)?)?;
    }
    Ok(())
}

type Inventory = std::collections::BTreeMap<String, String>;

fn receipt(root: &Path, asset: &Asset) -> PathBuf {
    root.join("receipts").join(&asset.sha256)
}

fn file_digest(path: &Path, job: &Job) -> anyhow::Result<String> {
    let mut file = fs::File::open(path)?;
    let mut digest = Sha256::new();
    loop {
        job.check()?;
        if std::io::copy(&mut Read::by_ref(&mut file).take(4 << 20), &mut digest)? == 0 {
            break;
        }
    }
    Ok(format!("{:x}", digest.finalize()))
}

// Reuse the installed payload only when the archive pin is unchanged. Never
// follow paths from a local receipt without reapplying the archive allowlist.
pub(super) fn reuse(
    key: &str,
    asset: &Asset,
    source: &Path,
    stage: &Path,
    job: &Job,
) -> anyhow::Result<bool> {
    let receipt_file = receipt(source, asset);
    if !receipt_file.is_file() {
        return Ok(false);
    }
    let sources = (|| -> anyhow::Result<Vec<_>> {
        let inventory: Inventory = serde_json::from_slice(&fs::read(&receipt_file)?)?;
        ensure!(!inventory.is_empty());
        let mut paths = vec![];
        for (name, expected) in inventory {
            ensure!(
                !name.contains([':', '\\'])
                    && !name.split('/').any(|s| matches!(s, "" | "." | ".."))
            );
            let relative = destination(key, &name, asset).context("unrecognized entry")?;
            let from = source.join(&relative);
            ensure!(fs::symlink_metadata(&from)?.is_file() && file_digest(&from, job)? == expected);
            paths.push((from, stage.join(relative), expected));
        }
        Ok(paths)
    })();
    let Ok(paths) = sources else {
        job.check()?;
        return Ok(false);
    };
    let dir = stage.join("receipts");
    fs::create_dir_all(&dir)?;
    // Validate all sources before writing. Copy failures must abort staging.
    for (from, to, expected) in paths {
        job.check()?;
        fs::create_dir_all(to.parent().context("path")?)?;
        let mut out = fs::File::create_new(&to)?;
        std::io::copy(&mut fs::File::open(from)?, &mut out)?;
        drop(out);
        ensure!(file_digest(&to, job)? == expected);
    }
    ensure!(verified_workers(stage, asset));
    fs::copy(receipt_file, receipt(stage, asset))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_traversal_tampering_and_cancellation() {
        use std::io::{Cursor, Write};
        let asset = Asset {
            url: String::new(),
            bytes: 0,
            sha256: String::new(),
            files: [("worker.exe".into(), format!("{:x}", Sha256::digest(b"ok")))].into(),
        };
        for (name, content, cancel, expected) in [
            ("../worker.exe", "ok", false, false),
            ("worker.exe", "bad", false, false),
            ("worker.exe", "ok", true, false),
            ("worker.exe", "ok", false, true),
        ] {
            let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
            zip.start_file(
                name,
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(content.as_bytes()).unwrap();
            let dir = tempfile::tempdir().unwrap();
            let job = Job::default();
            if cancel {
                job.cancel.cancel();
            }
            assert_eq!(
                extract("worker", &asset, zip.finish().unwrap(), dir.path(), &job).is_ok(),
                expected
            );
        }
    }

    #[test]
    fn incremental_reuse_rechecks_every_file_before_copying() {
        let old = tempfile::tempdir().unwrap();
        let next = tempfile::tempdir().unwrap();
        let pin = Asset {
            url: String::new(),
            bytes: 6,
            sha256: "a".repeat(64),
            files: Default::default(),
        };
        fs::create_dir(old.path().join("bin")).unwrap();
        fs::create_dir(old.path().join("receipts")).unwrap();
        let file = old.path().join("bin/cudart64_13.dll");
        fs::write(&file, b"valid").unwrap();
        let job = Job::default();
        let files = Inventory::from([(
            "cuda/bin/cudart64_13.dll".into(),
            file_digest(&file, &job).unwrap(),
        )]);
        let record = receipt(old.path(), &pin);
        fs::write(&record, serde_json::to_vec(&files).unwrap()).unwrap();
        let check = || reuse("cuda_cudart", &pin, old.path(), next.path(), &job).unwrap();
        fs::write(&file, b"wrong").unwrap();
        assert!(!check());
        assert!(!next.path().join("bin").exists());
        fs::write(&file, b"valid").unwrap();
        assert!(check());
        assert_eq!(
            fs::read(next.path().join("bin/cudart64_13.dll")).unwrap(),
            b"valid"
        );
        fs::write(record, b"{}").unwrap();
        assert!(!check());
    }

    #[test]
    #[ignore = "requires downloaded vendor archives"]
    fn vendor_layout() {
        let dir = PathBuf::from(std::env::var_os("TALETWILL_VENDOR_ARCHIVES").unwrap());
        let root = tempfile::tempdir().unwrap();
        for (key, asset) in super::super::catalog::runtimes() {
            let mut file = fs::File::open(dir.join(key)).unwrap();
            let mut digest = Sha256::new();
            assert_eq!(std::io::copy(&mut file, &mut digest).unwrap(), asset.bytes);
            assert_eq!(format!("{:x}", digest.finalize()), asset.sha256);
            if let Some(arch) = key.strip_prefix("device-") {
                let device = tempfile::tempdir().unwrap();
                extract(key, asset, file, device.path(), &Job::default()).unwrap();
                for subdir in ["rocblas/library", "hipblaslt/library"] {
                    assert!(
                        device.path().join("bin").join(subdir).exists(),
                        "{arch} {subdir}"
                    );
                }
            } else {
                extract(key, asset, file, root.path(), &Job::default()).unwrap();
            }
        }
        for name in [
            "amdhip64_7.dll",
            "rocblas.dll",
            "libhipblaslt.dll",
            "libtensilelite-host.dll",
            "origami.dll",
            "rocm_kpack.dll",
            "cudnn64_9.dll",
            "cublas64_13.dll",
            "nvrtc-builtins64_130.dll",
            "cudart64_13.dll",
            "curand64_10.dll",
        ] {
            assert!(root.path().join("bin").join(name).exists(), "{name}");
        }
        assert!(!root.path().join("bin/MIOpen.dll").exists());
    }
}
