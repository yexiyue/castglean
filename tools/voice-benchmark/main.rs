mod design;
use std::{path::PathBuf, time::Instant};
use talechime::{Device, DownloadConfig, Engine, ModelOptions, Registry};
#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    talechime::run_local(run()).await
}
async fn run() -> Result<(), Box<dyn std::error::Error>> {
    let a: Vec<_> = std::env::args().collect();
    if a.len() != 4 || !matches!(a[3].as_str(), "metal" | "cpu") {
        return Err("expected backend, model and cpu or metal".into());
    }
    let data = std::env::current_dir()?.join("data");
    let r = Registry::with_storage_paths(
        data.clone(),
        std::env::current_dir()?.join("cache"),
        &DownloadConfig {
            cache_dir: PathBuf::from(std::env::var("HOME")?).join(".cache/huggingface/hub"),
            endpoint: None,
            token: None,
        },
        Default::default(),
    )?;
    let mut o = ModelOptions::new(&a[1], &data);
    o.model = Some(a[2].clone());
    o.device = if a[3] == "metal" {
        Device::Metal
    } else {
        Device::Cpu
    };
    if matches!(a[1].as_str(), "design" | "prepare-design") {
        return design::run(&r, &a[2], o.device, a[1] == "prepare-design").await;
    }
    if std::env::var("HF_HUB_OFFLINE").as_deref() == Ok("1")
        && r.resource_status(&a[1], Some(&a[2])).await? != talechime::ResourceStatus::Ready
    {
        return Err("missing local model resources for offline synthesis".into());
    }
    o.voices = Some(data.join(talechime::VOICE_LIBRARY_DIR));
    let mut refs = std::collections::HashMap::new();
    if (a[1] == "qwen" && matches!(a[2].as_str(), "0.6b-base" | "1.7b-base"))
        || (std::path::Path::new("references.tsv").is_file()
            && r.capabilities_for(&a[1], Some(&a[2]))?.cloning)
    {
        let studio =
            talechime::VoiceStudio::at_registry(&r, data.join(talechime::VOICE_LIBRARY_DIR))?;
        for row in std::fs::read_to_string("references.tsv")?.lines() {
            let (name, text) = row.split_once('\t').ok_or("invalid reference")?;
            if name.is_empty()
                || name.len() > 64
                || !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
                || refs.contains_key(name)
            {
                return Err("invalid reference ID".into());
            }
            let bytes = std::fs::read(format!("{name}.wav"))?;
            let candidate = talechime::VoiceCandidate::new(
                name,
                name,
                bytes,
                text,
                None,
                talechime::VoiceSource::Imported,
            )?;
            let id = studio
                .install_candidate_for(&a[1], Some(&a[2]), &candidate)
                .await?;
            refs.insert(name.to_owned(), id);
        }
    }
    let resolved = r.resolve(&a[1], Some(&a[2]))?;
    println!(
        "revision backend-owned-text-v2:{}:{}",
        resolved.revision(),
        resolved.text_semantics_revision()
    );
    let t = Instant::now();
    let mut e = Engine::load(&r, o, |_| {}).await?;
    println!("load {}", t.elapsed().as_secs_f64());
    for line in std::io::stdin().lines() {
        let l = line?;
        let v: Vec<_> = l.split('|').collect();
        if !(4..=5).contains(&v.len())
            || v[0].is_empty()
            || !v[0].chars().all(|c| c.is_alphanumeric() || c == '-')
        {
            return Err("invalid benchmark row".into());
        }
        let speaker = if refs.is_empty() {
            v[1]
        } else {
            refs.get(v[1]).ok_or("unknown reference")?
        };
        let t = Instant::now();
        let mut options = talechime::SynthesisOptions::default();
        if let Some(seed) = v.get(4) {
            options.seed = talechime::SeedPolicy::Pinned(seed.parse()?);
        }
        let p = e
            .synthesize_pcm_with_options(
                v[2],
                speaker,
                (!v[3].is_empty()).then(|| v[3].to_owned()),
                16000000,
                options,
            )
            .await?;
        let elapsed = t.elapsed().as_secs_f64();
        let seconds = p.samples.len() as f64 / p.sample_rate as f64 / p.channels as f64;
        let mut w = hound::WavWriter::create(
            format!("{}.wav", v[0]),
            hound::WavSpec {
                channels: p.channels,
                sample_rate: p.sample_rate,
                bits_per_sample: 16,
                sample_format: hound::SampleFormat::Int,
            },
        )?;
        let mut peak = 0f32;
        for s in p.samples {
            assert!(s.is_finite());
            peak = peak.max(s.abs());
            w.write_sample((s * 32767.).round() as i16)?;
        }
        w.finalize()?;
        println!(
            "{} {} {} {} {}",
            v[0],
            elapsed,
            seconds,
            elapsed / seconds,
            peak
        );
    }
    e.close().await?;
    Ok(())
}
