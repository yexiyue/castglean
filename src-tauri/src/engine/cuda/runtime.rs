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
        format!(
            "taletwill-{kind}-worker-{target}{}",
            std::env::consts::EXE_SUFFIX
        )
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
fn windows_cudnn(root: &Path) -> Option<PathBuf> {
    let mut installs = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let version = entry.file_name();
            let minor = version.to_str()?.strip_prefix("v9.")?.parse::<u32>().ok()?;
            Some((minor, entry.path().join("bin")))
        })
        .collect::<Vec<_>>();
    installs.sort_by_key(|(minor, _)| std::cmp::Reverse(*minor));
    installs
        .into_iter()
        .flat_map(|(_, bin)| [bin.join("13.0/x64"), bin.join("13.0"), bin.join("x64"), bin])
        .find(|dir| dir.join("cudnn64_9.dll").is_file())
}

#[cfg(windows)]
pub(super) fn cudnn(cuda: &Path) -> Option<PathBuf> {
    windows_cudnn(&PathBuf::from(std::env::var_os("ProgramFiles")?).join("NVIDIA/CUDNN")).or_else(
        || {
            cuda.join("cudnn64_9.dll")
                .is_file()
                .then(|| cuda.to_owned())
        },
    )
}

#[cfg(not(windows))]
pub(super) fn cudnn(cuda: &Path) -> Option<PathBuf> {
    [
        cuda,
        Path::new("/usr/lib/x86_64-linux-gnu"),
        Path::new("/usr/lib64"),
        Path::new("/usr/lib"),
        Path::new("/usr/local/cuda-13.0/lib64"),
    ]
    .into_iter()
    .find(|dir| dir.join("libcudnn.so.9").is_file())
    .map(Path::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selects_latest_system_cudnn_for_cuda_13() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let install = |relative: &str| -> anyhow::Result<PathBuf> {
            let dir = root.path().join(relative);
            std::fs::create_dir_all(&dir)?;
            std::fs::write(dir.join("cudnn64_9.dll"), [])?;
            Ok(dir)
        };
        install("v9.29/bin/12.9")?;
        install("v8.9/bin")?;
        assert_eq!(windows_cudnn(root.path()), None);
        install("v9.9/bin")?;
        let newest = install("v9.21/bin/13.0")?;
        assert_eq!(windows_cudnn(root.path()), Some(newest));
        Ok(())
    }
}
