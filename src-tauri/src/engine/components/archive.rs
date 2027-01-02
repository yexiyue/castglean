//! Materialize only runtime assets from pinned vendor archives. No installer scripts.
use super::{Job, catalog::Asset};
use anyhow::{Context, ensure};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Seek},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::AsyncWriteExt;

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
    let mut budget = 4u64 << 30;
    for i in 0..archive.len() {
        job.check()?;
        let mut file = archive.by_index(i)?;
        if file.is_dir() {
            continue;
        }
        let name = file.name()?;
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
        let mut out = fs::File::create_new(target)?;
        let size = file.size();
        let mut remaining = size;
        while remaining > 0 {
            job.check()?;
            let n = remaining.min(4 << 20);
            ensure!(std::io::copy(&mut file.by_ref().take(n), &mut out)? == n);
            remaining -= n;
        }
        ensure!(file.read(&mut [0])? == 0);
        found += 1;
    }
    ensure!(verified_workers(root, asset));
    ensure!(found > 0 && (asset.files.is_empty() || found == asset.files.len()));
    Ok(())
}

pub(super) async fn fetch(key: &str, asset: &Asset, root: &Path, job: &Job) -> anyhow::Result<()> {
    use rig_reqwest::reqwest;
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .build()?;
    let mut response = tokio::select! {
        _ = job.cancel.cancelled() => anyhow::bail!("cancelled"),
        response = client.get(&asset.url).send() => response?.error_for_status()?,
    };
    ensure!(response.content_length().is_none_or(|n| n == asset.bytes));
    let mut file = tokio::fs::File::from_std(tempfile::tempfile_in(root)?);
    let mut digest = Sha256::new();
    let mut size = 0;
    while let Some(chunk) = tokio::select! {
        _ = job.cancel.cancelled() => anyhow::bail!("cancelled"),
        chunk = response.chunk() => chunk?,
    } {
        size += chunk.len() as u64;
        ensure!(size <= asset.bytes);
        digest.update(&chunk);
        file.write_all(&chunk).await?;
        job.advance(chunk.len() as u64);
    }
    ensure!(
        size == asset.bytes && format!("{:x}", digest.finalize()) == asset.sha256,
        "archive integrity"
    );
    job.set(super::ComponentPhase::Unpacking);
    file.flush().await?;
    let file = file.into_std().await;
    let (key, asset, root, job) = (key.to_owned(), asset.clone(), root.to_owned(), job.clone());
    tauri::async_runtime::spawn_blocking(move || extract(&key, &asset, file, &root, &job)).await?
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
