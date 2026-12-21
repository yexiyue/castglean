use rustfft::{FftPlanner, num_complex::Complex};
use std::f64::consts::TAU;

// Match the antialiased linear resize used for the reference evaluation.
pub(super) fn resample(x: &[f64], rate: usize) -> Vec<f32> {
    let len = (x.len() as f64 * 16000. / rate as f64).round_ties_even() as usize;
    let scale = x.len() as f64 / len as f64;
    (0..len)
        .map(|i| {
            let c = (i as f64 + 0.5) * scale - 0.5;
            let mut sum = 0.;
            let mut weight = 0.;
            let start = (c - scale).ceil() as usize;
            let end = ((c + scale) as usize + 1).min(x.len());
            for (j, sample) in x.iter().enumerate().take(end).skip(start) {
                let w = (1. - (j as f64 - c).abs() / scale).max(0.);
                sum += sample * w;
                weight += w;
            }
            (sum / weight) as f32
        })
        .collect()
}

pub(super) fn normalize(values: &mut [f32], width: usize, ddof: usize) {
    let n = values.len() / width;
    for col in 0..width {
        let it = values[col..].iter().step_by(width).map(|&v| f64::from(v));
        let mean = it.clone().sum::<f64>() / n as f64;
        let variance = it.map(|v| (v - mean).powi(2)).sum::<f64>() / (n - ddof) as f64;
        for v in values[col..].iter_mut().step_by(width) {
            *v = ((f64::from(*v) - mean) / (variance + 1e-7).sqrt()) as f32;
        }
    }
}

// SeamlessM4T: 25 ms Povey windows, Kaldi log mel, sample variance,
// then stack consecutive frames in pairs (drop a trailing odd frame).
pub(super) fn mel(x: &[f32]) -> Vec<f32> {
    let fft = FftPlanner::new().plan_fft_forward(512);
    let mut buf = vec![Complex::<f64>::default(); 512];
    let window: Vec<_> = (0..400)
        .map(|i| (0.5 - 0.5 * (TAU * i as f64 / 399.).cos()).powf(0.85))
        .collect();
    let mel = |f: f64| (1. + f / 700.).ln();
    let bins: Vec<_> = (0..257)
        .map(|k| (mel(k as f64 * 16000. / 512.) - mel(20.)) * 81. / (mel(8000.) - mel(20.)))
        .collect();
    let mut result = Vec::new();
    for frame in x.windows(400).step_by(160) {
        let mean = frame.iter().map(|&v| v as f64).sum::<f64>() / 400.;
        let mut prev = frame[0] as f64 - mean;
        for (i, &sample) in frame.iter().enumerate() {
            let v = sample as f64 - mean;
            buf[i] = Complex::new((v - 0.97 * prev) * 32768. * window[i], 0.);
            prev = v;
        }
        buf[400..].fill(Complex::default());
        fft.process(&mut buf);
        let mut bands = [0.; 80];
        for (&pos, v) in bins.iter().zip(&buf) {
            let left = pos.floor() as isize;
            for k in [left, left + 1] {
                if (1..=80).contains(&k) {
                    bands[k as usize - 1] += v.norm_sqr() * (1. - (pos - k as f64).abs());
                }
            }
        }
        result.extend(bands.map(|v| v.max(1.192092955078125e-7).ln() as f32));
    }
    normalize(&mut result, 80, 1);
    result.truncate(result.len() / 160 * 160);
    result
}
