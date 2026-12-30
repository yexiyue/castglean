//! System output or microphone. Enumeration never opens a stream. The device worker
//! owns the platform handle, detector and PCM, and releases the stream BEFORE
//! releasing the capture lease or publishing a result. Callers reserve
//! 44 + 48_000 * 60 * 2 bytes and retain their heartbeat until completion.
//!
//! Public errors (never include native errors, names or IDs):
//! input_busy: microphone or output lease held, capture_unsupported: missing API
//! or format, capture_unavailable: source absent or startup failed,
//! capture_permission: OS denied access, capture_interrupted: no usable prefix
//! after a gap, capture_no_speech: waiting ended without a trigger,
//! capture_silent: no non-silent samples. Interrupted usable prefixes carry true.
use crossbeam_queue::ArrayQueue;
use std::{
    sync::{
        Arc,
        atomic::{
            AtomicBool, AtomicU32,
            Ordering::{AcqRel, Acquire, Release},
        },
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant, SystemTime},
};

mod microphone;
mod segment;
pub(super) use segment::has_speech;
#[cfg(target_os = "linux")]
#[path = "capture/linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "capture/macos.rs"]
mod platform;
#[cfg(windows)]
#[path = "capture/windows.rs"]
mod platform;
#[cfg(test)]
mod tests;

const UNAVAILABLE: &str = "capture_unavailable";
const UNSUPPORTED: &str = "capture_unsupported";
const PERMISSION: &str = "capture_permission";
const INTERRUPTED: &str = "capture_interrupted";
type Output = Result<(Vec<i16>, u32, bool), String>;

static OCCUPIED: AtomicBool = AtomicBool::new(false);

struct Lease(());
pub(super) fn busy() -> bool {
    OCCUPIED.load(Acquire)
}
fn acquire() -> Result<Lease, String> {
    OCCUPIED
        .compare_exchange(false, true, AcqRel, Acquire)
        .map_err(|_| "input_busy")?;
    Ok(Lease(()))
}
impl Drop for Lease {
    fn drop(&mut self) {
        OCCUPIED.store(false, Release);
    }
}

type Sources = Vec<(String, String)>;

pub(super) fn is_microphone(source: &str) -> bool {
    source.starts_with("mic:")
}

pub(super) fn sources() -> Result<Sources, String> {
    merge_sources(platform::sources(), microphone::sources())
}

fn merge_sources(outputs: Result<Sources, String>, inputs: Sources) -> Result<Sources, String> {
    let mut sources = match outputs {
        Err(error) if inputs.is_empty() => return Err(error),
        other => other.unwrap_or_default(),
    };
    sources.extend(inputs);
    if sources.is_empty() {
        return Err(UNAVAILABLE.into());
    }
    Ok(sources)
}

#[derive(Default)]
struct Control {
    stop: AtomicBool,
    manual: AtomicBool,
    waiting: AtomicBool,
    peak: AtomicU32,
    millis: AtomicU32,
    limited: AtomicBool,
}

pub(super) struct Capture {
    state: Arc<Control>,
    worker: Option<JoinHandle<Output>>,
}

pub(super) fn start(source: &str, smart: bool) -> Result<Capture, String> {
    if source.is_empty() || source.len() > 4096 || source.contains('\0') {
        return Err(UNAVAILABLE.into());
    }
    let source = source.to_owned();
    if is_microphone(&source) {
        spawn(smart, move |pipe, state| {
            microphone::open(&source, pipe, state)
        })
    } else {
        spawn(smart, move |pipe, state| {
            platform::open(&source, pipe, state)
        })
    }
}

trait Device {
    fn pump(&mut self) -> Result<(), ()>;
}

fn spawn<D: Device>(
    smart: bool,
    open: impl FnOnce(Arc<Pipe>, &Control) -> Result<D, String> + Send + 'static,
) -> Result<Capture, String> {
    let lease = acquire()?;
    let state = Arc::new(Control {
        waiting: AtomicBool::new(smart),
        ..Control::default()
    });
    let signal = state.clone();
    let worker = thread::Builder::new()
        .name("listen-capture".into())
        .spawn(move || {
            let _lease = lease;
            let pipe = Arc::new(Pipe::with_control(signal.clone()));
            if signal.stop.load(Acquire) {
                return Err(INTERRUPTED.into());
            }
            let device = open(pipe.clone(), &signal)?;
            run(device, &pipe, &signal, smart)
        })
        .map_err(|_| UNAVAILABLE)?;
    Ok(Capture {
        state,
        worker: Some(worker),
    })
}

impl Capture {
    pub(super) fn meter(&self) -> (bool, f32, u32) {
        (
            self.state.waiting.load(Acquire),
            f32::from_bits(self.state.peak.swap(0, AcqRel)),
            self.state.millis.load(Acquire),
        )
    }
    /// Both sample and wall-clock caps survive consuming the result.
    pub(super) fn limited(&self) -> bool {
        self.state.limited.load(Acquire)
    }
    pub(super) fn manual(&self) {
        self.state.manual.store(true, Release);
    }
    pub(super) fn stop(&self) {
        self.state.stop.store(true, Release);
    }
    pub(super) fn try_finish(&mut self) -> Option<Output> {
        if !self.worker.as_ref()?.is_finished() {
            return None;
        }
        Some(
            self.worker
                .take()?
                .join()
                .unwrap_or_else(|_| Err(INTERRUPTED.into())),
        )
    }
}
impl Drop for Capture {
    fn drop(&mut self) {
        self.stop();
        // Discard and the session's stop timeout both run under the session
        // lock. Give normal teardown a short grace period, never join a stuck
        // driver. The worker still owns the lease until the device is gone.
        if let Some(worker) = &self.worker {
            let start = Instant::now();
            while !worker.is_finished() && start.elapsed() < Duration::from_millis(50) {
                thread::sleep(Duration::from_millis(1));
            }
        }
    }
}

// Preallocated interleaved native Float32 packets. On the FIRST overrun or gap
// latch failure: never accept later packets into the same recording.
const PACKET_BYTES: usize = 8192;
struct Packet {
    bytes: [u8; PACKET_BYTES],
    len: usize,
    rate: u32,
    channels: usize,
}
struct Pipe {
    control: Arc<Control>,
    queue: ArrayQueue<Packet>,
    failed: AtomicBool,
}
impl Pipe {
    #[cfg(test)]
    fn new() -> Self {
        Self::with_control(Arc::default())
    }
    fn with_control(control: Arc<Control>) -> Self {
        Self {
            control,
            queue: ArrayQueue::new(64),
            failed: AtomicBool::new(false),
        }
    }
    fn fail(&self) {
        self.failed.store(true, Release);
    }
    #[cfg(any(windows, target_os = "linux"))]
    fn silence(&self, bytes: usize) {
        if bytes > self.queue.capacity() * PACKET_BYTES {
            return self.fail();
        }
        for offset in (0..bytes).step_by(PACKET_BYTES) {
            self.push(
                &[0; PACKET_BYTES][..(bytes - offset).min(PACKET_BYTES)],
                48_000,
                2,
            );
        }
    }
    fn push(&self, data: &[u8], rate: u32, channels: usize) {
        if !(1..=32).contains(&channels)
            || !(8_000..=192_000).contains(&rate)
            || !data.len().is_multiple_of(4 * channels)
        {
            return self.fail();
        }
        for chunk in data.chunks(PACKET_BYTES / (4 * channels) * (4 * channels)) {
            if self.control.stop.load(Acquire) || self.failed.load(Acquire) {
                return;
            }
            let mut packet = Packet {
                bytes: [0; PACKET_BYTES],
                len: chunk.len(),
                rate,
                channels,
            };
            packet.bytes[..chunk.len()].copy_from_slice(chunk);
            if self.queue.push(packet).is_err() {
                return self.fail();
            }
        }
    }
}

fn run(device: impl Device, pipe: &Pipe, state: &Control, smart: bool) -> Output {
    let start = Instant::now();
    drive(device, pipe, state, smart, || {
        (start.elapsed(), SystemTime::now())
    })
}

fn drive(
    mut device: impl Device,
    pipe: &Pipe,
    state: &Control,
    smart: bool,
    mut clocks: impl FnMut() -> (Duration, SystemTime),
) -> Output {
    let mut segment = segment::Segment::new(smart);
    let mut previous = Duration::ZERO;
    let mut last_wall = None;
    let interrupted = loop {
        let (now, wall) = clocks();
        // Some monotonic clocks pause during sleep. Wall time may only stop
        // a take, never advance its audio clock or append post-wake samples.
        let max_gap = Duration::from_secs(1);
        let discontinuity = last_wall
            .replace(wall)
            .is_some_and(|before| !wall.duration_since(before).is_ok_and(|gap| gap <= max_gap));
        if discontinuity || now < previous || now.saturating_sub(previous) > max_gap {
            break true;
        }
        previous = now;
        // A late packet or a manual takeover must not restart an expired wait.
        if segment.expired(now) {
            state.limited.store(segment.limited(now), Release);
            break pipe.failed.load(Acquire);
        }
        segment.age(now);
        if state.manual.load(Acquire) {
            segment.manual(now);
        }
        let stopping = state.stop.load(Acquire);
        if !stopping && device.pump().is_err() {
            pipe.fail();
        }
        let failed = pipe.failed.load(Acquire);
        let mut done = false;
        for _ in 0..pipe.queue.len() {
            let Some(packet) = pipe.queue.pop() else {
                break;
            };
            match segment.feed(&packet, now) {
                Ok(false) => (),
                Ok(true) => {
                    done = true;
                    break;
                }
                Err(()) => {
                    pipe.fail();
                    done = true;
                    break;
                }
            }
        }
        segment.publish(state);
        if failed || done || stopping {
            state.limited.store(segment.limited(now), Release);
            break pipe.failed.load(Acquire);
        }
        thread::sleep(Duration::from_millis(4));
    };
    drop(device);
    segment.finish(interrupted)
}
