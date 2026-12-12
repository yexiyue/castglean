//! Synchronous scratch directory and PCM handoff for the separate CUDA worker.
use anyhow::ensure;
use std::path::Path;
use talechime::Pcm;

pub(in crate::engine) fn create(root: &Path) -> anyhow::Result<tempfile::TempDir> {
    std::fs::create_dir_all(root)?;
    Ok(tempfile::tempdir_in(root.canonicalize()?)?)
}

pub(in crate::engine) fn take_pcm(
    scratch: &Path,
    id: u32,
    max_bytes: usize,
) -> anyhow::Result<Pcm> {
    let path = scratch.join(format!("{id}.wav"));
    let scratch_path = scratch.canonicalize()?;
    ensure!(
        path.canonicalize()?.parent() == Some(scratch_path.as_path()),
        "CUDA audio is outside the private staging directory"
    );
    let pcm = read_pcm(&path, max_bytes)?;
    std::fs::remove_file(path)?;
    Ok(pcm)
}

fn read_pcm(path: &Path, max_bytes: usize) -> anyhow::Result<Pcm> {
    let mut reader = hound::WavReader::open(path)?;
    let spec = reader.spec();
    ensure!(
        spec.sample_format == hound::SampleFormat::Float
            && spec.bits_per_sample == 32
            && spec.channels == 1
            && spec.sample_rate == 24_000,
        "invalid CUDA PCM format"
    );
    ensure!(
        reader.len() > 0
            && reader.len() as usize <= max_bytes / size_of::<f32>()
            && reader.duration() <= 180 * spec.sample_rate,
        "CUDA PCM exceeds audio budget"
    );
    let samples = reader.samples::<f32>().collect::<Result<Vec<_>, _>>()?;
    ensure!(
        samples.iter().all(|sample| sample.is_finite()),
        "invalid CUDA samples"
    );
    Ok(Pcm {
        samples,
        channels: spec.channels,
        sample_rate: spec.sample_rate,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_the_worker_output_before_consuming_it_once() -> anyhow::Result<()> {
        let root = tempfile::tempdir()?;
        let dir = create(&root.path().join("worker"))?;
        let path = dir.path().join("7.wav");
        let mut wav = hound::WavWriter::create(
            &path,
            hound::WavSpec {
                channels: 1,
                sample_rate: 24_000,
                bits_per_sample: 32,
                sample_format: hound::SampleFormat::Float,
            },
        )?;
        wav.write_sample(0.5_f32)?;
        wav.finalize()?;
        assert!(take_pcm(dir.path(), 7, 3).is_err());
        assert!(path.is_file());
        assert_eq!(take_pcm(dir.path(), 7, 4)?.samples.as_slice(), &[0.5]);
        assert!(!path.exists());
        assert!(take_pcm(dir.path(), 7, 4).is_err());
        Ok(())
    }
}
