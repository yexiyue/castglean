//! Only system installations participate in worker library search paths.
use std::path::{Path, PathBuf};

#[derive(Clone, Copy)]
pub(super) enum Worker {
    Cuda,
    Cudnn,
}

impl Worker {
    pub(super) fn name(self, target: &str) -> String {
        let kind = match self {
            Self::Cuda => "cuda",
            Self::Cudnn => "cudnn",
        };
        format!("talechime-{kind}-{target}{}", std::env::consts::EXE_SUFFIX)
    }
}

#[cfg(windows)]
pub(super) fn cuda() -> Option<PathBuf> {
    let root = PathBuf::from(std::env::var_os("ProgramFiles")?)
        .join(r"NVIDIA GPU Computing Toolkit\CUDA\v13.0\bin");
    [root.join("x64"), root].into_iter().find(|dir| {
        [
            "cudart64_13.dll",
            "cublas64_13.dll",
            "cublasLt64_13.dll",
            "curand64_10.dll",
            "nvrtc64_130_0.dll",
            "nvrtc-builtins64_130.dll",
        ]
        .iter()
        .all(|lib| dir.join(lib).is_file())
    })
}

#[cfg(not(windows))]
pub(super) fn cuda() -> Option<PathBuf> {
    [
        "/usr/local/cuda-13.0/lib64",
        "/usr/local/cuda/lib64",
        "/usr/lib/x86_64-linux-gnu",
        "/usr/lib64",
        "/usr/lib",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|dir| {
        [
            "libcudart.so.13",
            "libcublas.so.13",
            "libcublasLt.so.13",
            "libcurand.so.10",
            "libnvrtc.so.13",
        ]
        .iter()
        .all(|lib| dir.join(lib).is_file())
    })
}

#[cfg(any(windows, test))]
fn version_dirs(root: &Path, major: u32) -> Vec<PathBuf> {
    let mut dirs = std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let name = name.to_str()?.trim_start_matches(['v', 'V']);
            let version = name
                .split('.')
                .map(str::parse::<u32>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            (version.first() == Some(&major) && version.len() <= 4).then(|| (version, entry.path()))
        })
        .collect::<Vec<_>>();
    dirs.sort_unstable_by(|a, b| b.cmp(a));
    dirs.into_iter().map(|(_, dir)| dir).collect()
}

#[cfg(any(windows, test))]
fn windows_cudnn(root: &Path, cuda: &Path) -> Vec<PathBuf> {
    // NVIDIA's archive uses bin directly. The installer can put CUDA-specific
    // files under a versioned subdirectory. Do not search arbitrary PATH entries.
    let mut candidates = Vec::new();
    for install in version_dirs(root, 9) {
        let bin = install.join("bin");
        for base in [&bin, &bin.join("x64")] {
            for dir in version_dirs(base, 13) {
                candidates.extend([dir.join("x64"), dir]);
            }
        }
        candidates.extend([bin.join("x64"), bin]);
    }
    candidates.push(cuda.to_owned());
    if cuda.ends_with("x64")
        && let Some(parent) = cuda.parent()
    {
        candidates.push(parent.to_owned());
    } else {
        candidates.push(cuda.join("x64"));
    }
    candidates
        .into_iter()
        .filter(|dir| dir.join("cudnn64_9.dll").is_file())
        .collect()
}

#[cfg(windows)]
pub(super) fn cudnn(cuda: &Path) -> Vec<PathBuf> {
    let Some(program_files) = std::env::var_os("ProgramFiles") else {
        return vec![];
    };
    windows_cudnn(&PathBuf::from(program_files).join("NVIDIA/CUDNN"), cuda)
}

#[cfg(not(windows))]
pub(super) fn cudnn(cuda: &Path) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    for dir in [
        cuda,
        Path::new("/usr/lib/x86_64-linux-gnu"),
        Path::new("/usr/lib64"),
        Path::new("/usr/lib"),
        Path::new("/usr/local/cuda-13.0/lib64"),
    ] {
        if dir.join("libcudnn.so.9").is_file() && !dirs.iter().any(|seen| seen == dir) {
            dirs.push(dir.to_owned());
        }
    }
    dirs
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recheck_finds_archive_installer_and_cuda_siblings_in_numeric_order() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let cuda = root.path().join("toolkit/bin/x64");
        let install = |relative: &str| -> anyhow::Result<PathBuf> {
            let dir = root.path().join(relative);
            std::fs::create_dir_all(&dir)?;
            std::fs::write(dir.join("cudnn64_9.dll"), [])?;
            Ok(dir)
        };
        install("v9.29/bin/12.9")?;
        install("v9.30/bin/130.0")?;
        install("v8.9/bin")?;
        install("v9.10bad/bin")?;
        assert!(windows_cudnn(root.path(), &cuda).is_empty());
        let archive = install("v9.9/bin")?;
        let toolkit = install("toolkit/bin")?;
        let original = install("v9.21/bin/13.0")?;
        let patch = install("v9.21.1/bin/13.4/x64")?;
        let latest = install("v9.28/bin/13.5")?;
        assert_eq!(
            windows_cudnn(root.path(), &cuda),
            [latest, patch, original, archive, toolkit]
        );
        Ok(())
    }
}
