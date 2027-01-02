//! One adapter per worker. HIP ordinals do not correspond to Vulkan indices.
use anyhow::{Context, ensure};
use hip_runtime::device::HipDevice;

// Fixed process exit codes let the host distinguish discovery from runtime
// failures without returning vendor diagnostics, paths or device identifiers.
const NO_ADAPTER: i32 = 20;
const DRIVER: i32 = 21;
const RUNTIME: i32 = 23;

fn eligible(index: usize) -> Result<usize, i32> {
    let gpu = HipDevice::new(index).map_err(|_| DRIVER)?;
    if gpu.is_integrated().map_err(|_| DRIVER)? {
        return Err(NO_ADAPTER);
    }
    candle_core::rocm_backend::runtime_info(index).map_err(|_| RUNTIME)?;
    gpu.total_memory().map_err(|_| RUNTIME)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let arg = args.next().context("missing worker argument")?;
    ensure!(args.next().is_none());
    if arg == "--select" {
        let mut failure = NO_ADAPTER;
        let count = HipDevice::device_count().unwrap_or_else(|_| std::process::exit(DRIVER));
        let (bytes, ordinal) = (0..count)
            .filter_map(|index| match eligible(index) {
                Ok(bytes) => Some((bytes, index)),
                Err(code) => {
                    failure = failure.max(code);
                    None
                }
            })
            .max()
            .unwrap_or_else(|| std::process::exit(failure));
        let arch = HipDevice::new(ordinal)?.arch()?.name;
        println!("{ordinal} {bytes} {arch}");
        return Ok(());
    }
    let index = std::env::var("TALECHIME_ROCM_DEVICE")?.parse()?;
    ensure!(eligible(index).is_ok());
    talechime::run_local(talechime::isolated::serve(
        std::path::Path::new(&arg),
        talechime::Device::Rocm,
    ))
    .await
}
