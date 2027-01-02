// Candle runs this sibling executable before enabling rocBLAS.
use candle_core::rocm_backend::{GemmBackend, verify};

fn main() -> anyhow::Result<()> {
    let mut args = std::env::args().skip(1);
    let ordinal = args
        .next()
        .ok_or_else(|| anyhow::anyhow!("missing adapter"))?
        .parse()?;
    anyhow::ensure!(args.next().as_deref() == Some("rocblas") && args.next().is_none());
    verify(ordinal, GemmBackend::RocBlas)?;
    Ok(())
}
