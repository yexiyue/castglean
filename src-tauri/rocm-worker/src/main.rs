//! One adapter per worker. HIP ordinals do not correspond to Vulkan indices.
use anyhow::{Context, ensure};
use hip_runtime::device::HipDevice;

fn eligible(index: usize) -> Option<usize> {
    let gpu = HipDevice::new(index).ok()?;
    if gpu.is_integrated().ok()? {
        return None;
    }
    candle_core::rocm_backend::runtime_info(index).ok()?;
    gpu.total_memory().ok()
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let mut args = std::env::args_os().skip(1);
    let arg = args.next().context("missing worker argument")?;
    ensure!(args.next().is_none());
    if arg == "--select" {
        let (bytes, ordinal) = (0..HipDevice::device_count()?)
            .filter_map(|index| Some((eligible(index)?, index)))
            .max()
            .context("no supported discrete adapter")?;
        let arch = HipDevice::new(ordinal)?.arch()?.name;
        println!("{ordinal} {bytes} {arch}");
        return Ok(());
    }
    let index = std::env::var("TALECHIME_ROCM_DEVICE")?.parse()?;
    ensure!(eligible(index).is_some());
    talechime::run_local(talechime::isolated::serve(
        std::path::Path::new(&arg),
        talechime::Device::Rocm,
    ))
    .await
}
