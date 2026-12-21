use anyhow::{Result, ensure};
use rustfft::{FftPlanner, num_complex::Complex};
use std::f64::consts::TAU;

/// Decode the bounded, validated mono waveform used by recording analyzers.
pub fn decode(wav: &[u8]) -> Result<(Vec<f64>, usize)> {
    ensure!(wav.len() <= 16 * 1024 * 1024);
    let mut reader = hound::WavReader::new(wav)?;
    let s = reader.spec();
    let rate = s.sample_rate as usize;
    ensure!((16000..=96000).contains(&rate) && (1..=2).contains(&s.channels));
    let limit = 15 * rate * s.channels as usize;
    let mut x: Vec<f64> = match s.sample_format {
        hound::SampleFormat::Float => reader
            .samples::<f32>()
            .take(limit)
            .map(|v| v.map(f64::from))
            .collect::<Result<_, _>>()?,
        hound::SampleFormat::Int => {
            let denom = 2f64.powi(i32::from(s.bits_per_sample) - 1);
            reader
                .samples::<i32>()
                .take(limit)
                .map(|v| v.map(|n| n as f64 / denom))
                .collect::<Result<_, _>>()?
        }
    };
    if s.channels == 2 {
        x = x
            .as_chunks::<2>()
            .0
            .iter()
            .map(|[left, right]| (left + right) * 0.5)
            .collect();
    }
    ensure!(
        x.len() >= rate * 2
            && x.iter().all(|v| v.is_finite() && v.abs() <= 16.)
            && x.iter().any(|v| v.abs() >= 0.001)
    );
    Ok((x, rate))
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    let k = p * (sorted.len() - 1) as f64;
    sorted[k as usize] * (1. - k.fract()) + sorted[k.ceil() as usize] * k.fract()
}

pub(super) fn pitch(x: &[f64], rate: usize) -> Result<(u16, u8)> {
    use rsworld_sys::{Dio, DioOption, GetSamplesForDIO, StoneMask};
    let opt = DioOption {
        f0_floor: 65.,
        f0_ceil: 500.,
        channels_in_octave: 2.,
        frame_period: 10.,
        speed: 1,
        allowed_range: 0.1,
    };
    let fs = rate as i32;
    let n = x.len() as i32;
    // SAFETY: decode bounds n to 15 s at 96 kHz. WORLD determines the
    // common output length from precisely these inputs. All buffers are
    // disjoint, live throughout each synchronous call and never retained.
    let count = unsafe { GetSamplesForDIO(fs, n, opt.frame_period) };
    ensure!((1..=1501).contains(&count));
    let mut times = vec![0.; count as usize];
    let mut f0 = times.clone();
    let mut refined = times.clone();
    // SAFETY: all three buffers have exactly count elements as above.
    unsafe {
        Dio(x.as_ptr(), n, fs, &opt, times.as_mut_ptr(), f0.as_mut_ptr());
        StoneMask(
            x.as_ptr(),
            n,
            fs,
            times.as_ptr(),
            f0.as_ptr(),
            count,
            refined.as_mut_ptr(),
        );
    }
    refined.retain(|v| *v > 0. && v.is_finite());
    ensure!(refined.len() >= 80 && refined.len() * 5 >= count as usize);
    refined.sort_unstable_by(f64::total_cmp);
    let q = |p| percentile(&refined, p);
    Ok((
        q(0.5).round() as u16,
        (12. * (q(0.9) / q(0.1)).log2()).round() as u8,
    ))
}

pub(super) fn balance(x: &[f64], rate: usize) -> i16 {
    let n = (rate as f64 * 0.04).round() as usize;
    let fft = FftPlanner::new().plan_fft_forward(n);
    let window: Vec<_> = (0..n)
        .map(|i| 0.5 - 0.5 * (TAU * i as f64 / (n - 1) as f64).cos())
        .collect();
    let mut buf = vec![Complex::<f64>::default(); n];
    let mut frames = Vec::new();
    let mut peak = 0f64;
    for frame in x.windows(n).step_by((rate as f64 * 0.01).round() as usize) {
        for ((v, s), w) in buf.iter_mut().zip(frame).zip(&window) {
            *v = Complex::new(s * w, 0.);
        }
        fft.process(&mut buf);
        let sum = |a: usize, b: usize| buf[a..b].iter().map(|v| v.norm_sqr()).sum::<f64>();
        let energy = sum(0, n / 2 + 1);
        peak = peak.max(energy);
        frames.push((
            energy,
            10. * ((sum(60, 200) + 1e-12) / (sum(2, 60) + 1e-12)).log10(),
        ));
    }
    let mut ratios: Vec<_> = frames
        .into_iter()
        .filter(|p| p.0 > peak * 0.02)
        .map(|p| p.1)
        .collect();
    ratios.sort_unstable_by(f64::total_cmp);
    if ratios.is_empty() {
        return 0;
    }
    percentile(&ratios, 0.5).round() as i16
}
