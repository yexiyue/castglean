//! Explicit, opt-in download of just the auxiliary recognizer pinned by TaleChime.
use talechime_backends::downloads::{DownloadConfig, Downloads, FileProgressBridge, HubResource};

#[tokio::main(flavor = "current_thread")]
async fn main() -> anyhow::Result<()> {
    let files: Vec<serde_json::Value> = serde_json::from_str(include_str!(
        "../../../talechime/crates/talechime-backends/src/asr/sensevoice.json"
    ))?;
    let cache = std::env::args_os()
        .nth(1)
        .ok_or_else(|| anyhow::anyhow!("HUB_CACHE"))?;
    let downloads = Downloads::new(&DownloadConfig {
        cache_dir: cache.into(),
        token: None,
        endpoint: None,
    })?;
    for file in files {
        let field = |key: &str| {
            file[key]
                .as_str()
                .ok_or_else(|| anyhow::anyhow!("bad {key}"))
        };
        let resource = HubResource {
            repo: field("repo")?,
            revision: field("revision")?,
            filename: field("filename")?,
            size: file["size"]
                .as_u64()
                .ok_or_else(|| anyhow::anyhow!("bad size"))?,
            sha256: field("sha256")?,
        };
        let (tx, mut rx) = tokio::sync::mpsc::channel(8);
        let progress = FileProgressBridge::new(tx, resource.filename.into(), resource.size);
        let (result, _) = tokio::join!(downloads.ensure_resource(resource, progress), async {
            while rx.recv().await.is_some() {}
        });
        result?;
        println!("{} {} verified", resource.filename, resource.size);
    }
    Ok(())
}
