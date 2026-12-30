//! Pure sample/clock state. Never runs on the native callback.
use super::{Control, Duration, INTERRUPTED, Output, Packet, Release};
use std::collections::VecDeque;
use webrtc_vad::{SampleRate, Vad, VadMode};

const WAIT: Duration = Duration::from_secs(30);
const TAIL: Duration = Duration::from_millis(1200);
const LIMIT: Duration = Duration::from_secs(60);

pub(super) struct Segment {
    format: Option<(u32, usize)>,
    rate: u32,
    down: Converter,
    detector: Option<Detector>,
    pre: VecDeque<i16>,
    pcm: Vec<i16>,
    peak: f32,
    waiting: bool,
    deadline: Duration,
    last_voice: Duration,
    last_input: Duration,
}

impl Segment {
    pub(super) fn new(smart: bool) -> Self {
        Self {
            format: None,
            rate: 48_000,
            down: Converter::default(),
            detector: smart.then(Detector::new),
            pre: VecDeque::new(),
            pcm: Vec::new(),
            peak: 0.,
            waiting: smart,
            deadline: if smart { WAIT } else { LIMIT },
            last_voice: Duration::ZERO,
            last_input: Duration::ZERO,
        }
    }

    fn trigger(&mut self, now: Duration) {
        self.waiting = false;
        self.pcm.extend(self.pre.drain(..));
        self.deadline = now + LIMIT - self.duration();
        self.last_voice = now;
    }

    // A stopped WASAPI render client can deliver no packets at all. Age out
    // its history on the host clock, including partial VAD frames and votes.
    pub(super) fn age(&mut self, now: Duration) {
        if !self.waiting || self.pre.is_empty() {
            return;
        }
        let idle = now.saturating_sub(self.last_input);
        let keep = (Duration::from_secs(2).saturating_sub(idle).as_nanos() * u128::from(self.rate)
            / 1_000_000_000) as usize;
        self.pre.drain(..self.pre.len().saturating_sub(keep));
        if self.pre.is_empty() && idle >= Duration::from_millis(200) {
            self.detector = Some(Detector::new());
            self.down = Converter::default();
        }
    }

    pub(super) fn manual(&mut self, now: Duration) {
        if self.waiting {
            self.trigger(now);
            self.detector = None;
        }
    }

    fn duration(&self) -> Duration {
        Duration::from_millis(self.pcm.len() as u64 * 1000 / u64::from(self.rate))
    }

    pub(super) fn limited(&self, now: Duration) -> bool {
        !self.waiting && (now >= self.deadline || self.pcm.len() >= self.rate as usize * 60)
    }

    pub(super) fn expired(&self, now: Duration) -> bool {
        now >= self.deadline
            || (!self.waiting
                && self.detector.as_ref().is_some_and(|d| {
                    now.saturating_sub(self.last_voice) >= d.tail()
                        || now.saturating_sub(self.last_input) >= TAIL
                }))
    }

    pub(super) fn publish(&mut self, state: &Control) {
        state.waiting.store(self.waiting, Release);
        state
            .millis
            .store(self.duration().as_millis() as u32, Release);
        state
            .peak
            .fetch_max(std::mem::take(&mut self.peak).to_bits(), Release);
    }

    pub(super) fn feed(&mut self, packet: &Packet, now: Duration) -> Result<bool, ()> {
        self.last_input = now;
        let format = (packet.rate, packet.channels);
        if let Some(known) = self.format {
            if format != known {
                return Err(());
            }
        } else {
            self.format = Some(format);
            self.rate = packet.rate.min(48_000);
            self.pcm.reserve_exact(self.rate as usize * 60);
            if self.waiting {
                self.pre.reserve_exact(self.rate as usize * 2);
            }
        }
        for frame in packet.bytes[..packet.len].chunks_exact(4 * packet.channels) {
            let sum: f32 = frame
                .as_chunks::<4>()
                .0
                .iter()
                .copied()
                .map(f32::from_ne_bytes)
                .sum();
            if !sum.is_finite() {
                return Err(());
            }
            let value = (sum / packet.channels as f32).clamp(-1., 1.);
            self.peak = self.peak.max(value.abs());
            let sample = (value * 32767.).round() as i16;
            // Preserve the native track up to the reservation ceiling. Only
            // high-rate device streams need a rate conversion on this path.
            let output = if packet.rate > self.rate {
                self.down.push(sample, packet.rate, self.rate)
            } else {
                Some(sample)
            };
            if let Some(x) = output
                && self.sample(x, now)?
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    fn sample(&mut self, x: i16, now: Duration) -> Result<bool, ()> {
        let waiting = self.waiting;
        if waiting {
            if self.pre.len() == 2 * self.rate as usize {
                self.pre.pop_front();
            }
            self.pre.push_back(x);
        } else {
            self.pcm.push(x);
            if self.pcm.len() >= 60 * self.rate as usize {
                return Ok(true);
            }
        }
        if let Some(d) = &mut self.detector
            && let Some(speech) = d.push(x, self.rate)?
        {
            if waiting && d.started {
                self.trigger(now);
            } else if !waiting {
                if speech {
                    self.last_voice = now;
                }
                if d.quiet >= d.tail().as_millis() as usize / 20 {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    pub(super) fn finish(self, interrupted: bool) -> Output {
        if !self.pcm.iter().any(|s| s.unsigned_abs() > 8) {
            return Err(if interrupted {
                INTERRUPTED
            } else if self.waiting {
                "capture_no_speech"
            } else {
                "capture_silent"
            }
            .into());
        }
        Ok((self.pcm, self.rate, interrupted))
    }
}

// Fractional box filter. Keep phase across packet boundaries, including
// 44.1 kHz sources. At most two outputs for a single input (8 kHz -> 16 kHz).
#[derive(Default)]
struct Converter {
    phase: u32,
    sum: i64,
}
impl Converter {
    fn push(&mut self, x: i16, from: u32, to: u32) -> Option<i16> {
        let used = to.min(from - self.phase);
        self.sum += i64::from(x) * i64::from(used);
        self.phase += used;
        if self.phase < from {
            return None;
        }
        let output = (self.sum / i64::from(from)) as i16;
        self.phase = to - used;
        self.sum = i64::from(x) * i64::from(self.phase);
        Some(output)
    }
}

// WebRTC often calls every frame of continuous backing speech. Compare
// against a stable background only, keeping the original WebRTC vote for
// changing onsets. Never filter the actual reference PCM.
const BANDS: usize = 6;
type Levels = [f32; BANDS];

fn levels(frame: &[i16; 320]) -> Levels {
    // Six Haar detail bands. O(frame length), no FFT or callback allocation.
    let mut samples = frame.map(f32::from);
    let mut n = samples.len();
    std::array::from_fn(|_| {
        n /= 2;
        let mut energy = 0.;
        for i in 0..n {
            let (a, b) = (samples[i * 2], samples[i * 2 + 1]);
            samples[i] = (a + b) * 0.5;
            energy += ((a - b) * 0.5).powi(2);
        }
        (energy / n as f32).sqrt()
    })
}

#[derive(Default)]
struct Background {
    frames: usize,
    sum: Levels,
    square: Levels,
    floor: Option<Levels>,
    support: u8,
}
impl Background {
    fn observe(&mut self, bands: Levels) {
        self.frames += 1;
        for (i, x) in bands.into_iter().enumerate() {
            self.sum[i] += x;
            self.square[i] += x * x;
        }
        if !self.frames.is_multiple_of(10) {
            return;
        }
        let mean = self.sum.map(|x| x * 0.1);
        // Coefficient of variation <= 30% in at least four bands.
        let stable = (0..BANDS)
            .filter(|&i| mean[i] > 8. && self.square[i] * 0.1 <= 1.09 * mean[i] * mean[i])
            .count()
            >= 4;
        // Protect weak onsets during the first second. Later update
        // only on steady blocks and freeze the floor at the trigger.
        if stable {
            if self.frames == 10 {
                self.floor = Some(mean);
            } else if self.frames > 50
                && let Some(floor) = &mut self.floor
            {
                for (base, value) in floor.iter_mut().zip(mean) {
                    *base += 0.25 * (value - *base);
                }
            }
        }
        self.sum = [0.; BANDS];
        self.square = [0.; BANDS];
    }
}

struct Detector {
    silent: u8,
    started: bool,
    background: Background,
    vad: Vad,
    converter: Converter,
    frame: [i16; 320],
    used: usize,
    votes: u16,
    quiet: usize,
}
impl Detector {
    fn new() -> Self {
        Self {
            vad: Vad::new_with_rate_and_mode(SampleRate::Rate16kHz, VadMode::Aggressive),
            converter: Converter::default(),
            frame: [0; 320],
            used: 0,
            votes: 0,
            silent: 0,
            started: false,
            background: Background::default(),
            quiet: 0,
        }
    }
    // Persistent backing can hide quiet syllables. Allow one extra 600ms
    // pause only when there is a stable bed. See capture-validation.md.
    fn tail(&self) -> Duration {
        if self.background.floor.is_some() {
            Duration::from_millis(1800)
        } else {
            TAIL
        }
    }
    fn classify(&mut self, voiced: bool) -> bool {
        if self.background.frames == 0 && !voiced {
            return false;
        }
        if self.started && self.background.floor.is_none() {
            return voiced;
        }
        // Ignore WebRTC hangover votes on digitally silent frames. A short
        // effect alone can otherwise contribute six votes with its tail.
        let audible = self.frame.iter().any(|s| s.unsigned_abs() > 8);
        if !self.started {
            self.silent = if audible {
                0
            } else {
                self.silent.saturating_add(1)
            };
            if self.silent >= 10 {
                self.background = Background::default();
                self.votes = 0;
                return false;
            }
        }
        let bands = levels(&self.frame);
        let bg = &mut self.background;
        if !self.started {
            bg.observe(bands);
        }
        let contrast = |factor: f32| {
            voiced
                && bg.floor.is_none_or(|base| {
                    bands
                        .iter()
                        .zip(base)
                        .filter(|(x, b)| **x >= factor * b.max(8.))
                        .count()
                        >= 2
                })
        };
        if self.started {
            // Hysteresis: allow softer continuation, but do not restart
            // the quiet timer for an isolated transient.
            bg.support = (bg.support << 1 | u8::from(contrast(1.55))) & 31;
            return bg.support.count_ones() >= 2;
        }
        self.votes = (self.votes << 1 | u16::from(audible && contrast(1.9))) & 0x3ff;
        if bg.frames == 10 && bg.floor.is_some() {
            self.votes = 0;
        }
        self.started = bg.frames >= 10 && self.votes.count_ones() >= 6;
        if self.votes == 0 && bg.floor.is_none() {
            self.background = Background::default();
        }
        self.started
    }
    fn push(&mut self, x: i16, rate: u32) -> Result<Option<bool>, ()> {
        let mut result = None;
        // Split sub-16k samples into two equal intervals before filtering.
        let repeat = if rate < 16_000 { 2 } else { 1 };
        for _ in 0..repeat {
            let Some(sample) = self.converter.push(x, rate * repeat, 16_000) else {
                continue;
            };
            self.frame[self.used] = sample;
            self.used += 1;
            if self.used == self.frame.len() {
                self.used = 0;
                let voiced = self.vad.is_voice_segment(&self.frame)?;
                let voiced = self.classify(voiced);
                self.quiet = if voiced { 0 } else { self.quiet + 1 };
                result = Some(voiced);
            }
        }
        Ok(result)
    }
}

/// Recheck the actual selection or isolated track on a background worker.
/// A positive result still requires listening and user confirmation.
pub(in super::super) fn has_speech(pcm: &[i16], rate: u32) -> bool {
    if !(8_000..=192_000).contains(&rate) || pcm.len() > 60 * rate as usize {
        return false;
    }
    let mut detector = Detector::new();
    for &sample in pcm {
        match detector.push(sample, rate) {
            Ok(Some(_)) if detector.started => return true,
            Err(()) => return false,
            _ => (),
        }
    }
    false
}
