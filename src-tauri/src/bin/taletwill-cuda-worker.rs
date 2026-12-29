//! CUDA imports are confined to this separately built executable.
#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let scratch = std::env::args_os()
        .nth(1)
        .ok_or_else(|| anyhow::anyhow!("missing scratch directory"))?;
    talechime::run_local(taletwill_lib::serve_cuda(std::path::Path::new(&scratch))).await
}
