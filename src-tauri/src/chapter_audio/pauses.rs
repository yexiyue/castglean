use talechime::Pcm;

/// D pass: shorten only interior pauses, keeping both speech boundaries intact.
pub(super) fn compact(pcm: &mut Pcm) {
    let channels = usize::from(pcm.channels);
    let window = (pcm.sample_rate / 100) as usize;
    let fade = (pcm.sample_rate / 200) as usize;
    let samples = &mut pcm.samples;
    if channels == 0 || fade == 0 || !samples.len().is_multiple_of(channels) {
        return;
    }

    let stride = window * channels;
    let mut start = 0;
    let mut read = 0;
    let mut written = 0;
    // Only a voiced window closes a run, so even a partial quiet tail survives.
    for (end, offset) in (0..samples.len()).step_by(stride).enumerate() {
        let block = &samples[offset..(offset + stride).min(samples.len())];
        if quiet(block, channels, window) {
            continue;
        }
        let count = end - start;
        let left = start;
        start = end + 1;
        if left == 0 || count <= 48 {
            continue;
        }

        // Match continuous.py's window midpoint, then round in frames.
        let keep = if count > 150 { 66 } else { 44 };
        let remove = (count - keep) * window;
        let mid = (left + count / 2) * window;
        let i = (mid - remove / 2) * channels;
        let j = i + remove * channels;
        let overlap = fade * channels;
        if !samples[i - overlap..j + overlap]
            .iter()
            .all(|x| x.abs() < 0.02)
        {
            continue;
        }
        for k in 0..overlap {
            let mix = (k / channels) as f64 / fade as f64;
            let a = f64::from(samples[i - overlap + k]);
            let b = f64::from(samples[j - overlap + k]);
            samples[i - overlap + k] = (a * (1.0 - mix) + b * mix) as f32;
        }

        // Move each retained span once without disturbing unread windows.
        samples.copy_within(read..i, written);
        written += i - read;
        read = j;
    }
    if read != 0 {
        samples.copy_within(read.., written);
        samples.truncate(written + samples.len() - read);
    }
}

fn quiet(block: &[f32], channels: usize, window: usize) -> bool {
    const POWER: f64 = 6.309_573_444_801_93e-6; // -52 dBFS
    (0..channels).all(|channel| {
        let energy: f64 = block[channel..]
            .iter()
            .step_by(channels)
            .map(|&x| f64::from(x).powi(2))
            .sum();
        energy / (window as f64) < POWER
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mono(samples: Vec<f32>) -> Pcm {
        Pcm {
            samples,
            sample_rate: 24_000,
            channels: 1,
        }
    }

    #[test]
    fn applies_strict_duration_boundaries_and_preserves_edges() {
        let mut input = vec![0.0; 600 * 24];
        let mut expected = input.clone();
        for (ms, kept) in [(480, 480), (490, 440), (1500, 440), (1510, 660)] {
            input.extend([0.5; 240]);
            expected.extend([0.5; 240]);
            input.extend(vec![0.0; ms * 24]);
            expected.extend(vec![0.0; kept * 24]);
        }
        input.extend([0.3; 240]);
        input.extend(vec![0.0; 600 * 24 + 1]);
        expected.extend([0.3; 240]);
        expected.extend(vec![0.0; 600 * 24 + 1]);
        let mut pcm = mono(input);
        compact(&mut pcm);
        assert_eq!(pcm.samples, expected);
    }

    #[test]
    fn protects_sparse_peaks_in_cut_and_both_safety_margins() {
        for index in [230 * 24 - 120, 300 * 24, 390 * 24 + 119] {
            let mut pcm = mono(vec![0.0; 620 * 24]);
            pcm.samples[..240].fill(0.5);
            pcm.samples[610 * 24..].fill(0.5);
            pcm.samples[index] = -0.02;
            let original = pcm.samples.clone();
            compact(&mut pcm);
            assert_eq!(pcm.samples, original);
        }
    }

    #[test]
    fn checks_power_per_channel_and_crossfades_on_frame_boundaries() {
        let mut pcm = Pcm {
            samples: vec![0.0; 620 * 2],
            sample_rate: 1000,
            channels: 2,
        };
        for (frame, pair) in pcm.samples.as_chunks_mut::<2>().0.iter_mut().enumerate() {
            pair.copy_from_slice(match frame {
                10..310 => &[0.0025, -0.001],
                310..610 => &[-0.0025, 0.001],
                _ => &[0.0, 0.0026],
            });
        }
        compact(&mut pcm);
        assert_eq!(pcm.samples.len(), 460 * 2);
        for frame in 225..=230 {
            let gain = 1.0 - (frame - 225) as f32 * 0.4;
            assert!((pcm.samples[2 * frame] - 0.0025 * gain).abs() < 1e-9);
            assert!((pcm.samples[2 * frame + 1] + 0.001 * gain).abs() < 1e-9);
        }
        assert_eq!(&pcm.samples[900..], &[0.0, 0.0026].repeat(10));
    }
}
