//! Generate private WAV candidates without committing them to the user's library.
use std::{io::Write, time::Instant};
use talechime::{DesignOptions, Device, Registry, VoiceStudio};

pub async fn run(
    registry: &Registry,
    engine: &str,
    device: Device,
    prepare: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let studio =
        VoiceStudio::at_registry(registry, registry.root().join(talechime::VOICE_LIBRARY_DIR))?;
    let status = studio
        .engines()
        .await?
        .into_iter()
        .find(|entry| entry.id == engine && entry.devices.contains(&device))
        .ok_or("design engine or device unavailable")?;
    if prepare {
        if !status.ready {
            let (tx, mut rx) = tokio::sync::mpsc::channel(16);
            let transfer = registry.design_plan(engine).await?;
            let (prepared, _) = tokio::join!(transfer.prepare(tx), async {
                while rx.recv().await.is_some() {}
            });
            prepared?;
        }
        if !studio
            .engines()
            .await?
            .iter()
            .any(|entry| entry.id == engine && entry.ready)
        {
            return Err("design resources incomplete".into());
        }
        println!("{engine} ready");
        return Ok(());
    }
    if !status.ready {
        return Err("design resources missing, no downloads during inference".into());
    }
    for line in std::io::stdin().lines() {
        let line = line?;
        let [id, seed, text, description] = line
            .split('|')
            .collect::<Vec<_>>()
            .try_into()
            .map_err(|_| "expected id|seed|text|description")?;
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err("invalid candidate id".into());
        }
        let seed = seed.parse::<u64>()?;
        let options = DesignOptions {
            engine: Some(engine.into()),
            device,
            name: Some(id.into()),
            id: Some(id.to_lowercase()),
            description: description.into(),
            text: Some(text.into()),
            seed: Some(seed),
        };
        let start = Instant::now();
        let (tx, mut rx) = tokio::sync::mpsc::channel(16);
        let (candidate, _) = tokio::join!(studio.design_candidate(options, tx), async {
            while rx.recv().await.is_some() {}
        });
        let candidate = candidate?;
        let seconds = candidate.asset().duration_seconds();
        let elapsed = start.elapsed().as_secs_f64();
        std::fs::File::create_new(format!("{id}.wav"))?.write_all(candidate.wav())?;
        println!("{id} {elapsed} {seconds} {} {seed}", elapsed / seconds);
    }
    Ok(())
}
