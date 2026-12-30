//! Metadata enumeration is independent of CPAL. Only the capture worker
//! resolves a selected input, creates the stream and drops it on that thread.
use super::{
    Acquire, Arc, Control, INTERRUPTED, PACKET_BYTES, Pipe, Sources, UNAVAILABLE, UNSUPPORTED,
    platform,
};
use cpal::{
    FromSample, SampleFormat, SizedSample,
    traits::{DeviceTrait, HostTrait, StreamTrait},
};

const DEFAULT: &str = "mic:default";

pub(super) fn sources() -> Sources {
    microphone_sources(platform::inputs())
}

fn microphone_sources(mut devices: Sources) -> Sources {
    // CPAL 0.16 resolves named inputs by label. Never guess between namesakes.
    let mut counts = std::collections::HashMap::new();
    for (key, name) in &devices {
        if key != "default" {
            *counts.entry(name.clone()).or_insert(0usize) += 1;
        }
    }
    devices.retain(|(key, name)| {
        !name.trim().is_empty()
            && key.len() <= 4092
            && !key.contains('\0')
            && (key == "default" || counts[name] == 1)
    });
    devices.sort_by_key(|(key, _)| key != "default");
    devices
        .into_iter()
        .take(64)
        .map(|(key, name)| (format!("mic:{key}"), name))
        .collect()
}

fn resolve(source: &str) -> Result<cpal::Device, String> {
    let host = cpal::default_host();
    if source == DEFAULT {
        return host
            .default_input_device()
            .ok_or_else(|| UNAVAILABLE.into());
    }
    // Recheck native identity after hot-plug. Never fall back to default.
    let (_, name) = sources()
        .into_iter()
        .find(|(id, _)| id == source)
        .ok_or(UNAVAILABLE)?;
    let mut matching = host
        .input_devices()
        .map_err(|_| UNAVAILABLE)?
        .filter(|device| device.name().is_ok_and(|label| label == name));
    let device = matching.next().ok_or(UNAVAILABLE)?;
    if matching.next().is_some() {
        return Err(UNAVAILABLE.into());
    }
    Ok(device)
}

pub(super) fn open(source: &str, pipe: Arc<Pipe>, state: &Control) -> Result<cpal::Stream, String> {
    let device = resolve(source)?;
    if state.stop.load(Acquire) {
        return Err(INTERRUPTED.into());
    }
    let config = device.default_input_config().map_err(|_| UNAVAILABLE)?;
    let rate = config.sample_rate().0;
    let channels = usize::from(config.channels());
    if !(8_000..=192_000).contains(&rate) || !(1..=32).contains(&channels) {
        return Err(UNSUPPORTED.into());
    }
    // Some backends already start delivering during build_input_stream.
    if state.stop.load(Acquire) {
        return Err(INTERRUPTED.into());
    }
    let format = config.sample_format();
    let config = config.into();
    let error = pipe.clone();
    macro_rules! input {
        ($t:ty) => {
            device.build_input_stream(
                &config,
                move |data: &[$t], _| push(&pipe, data, rate, channels),
                move |_| error.fail(),
                None,
            )
        };
    }
    let stream = match format {
        SampleFormat::F32 => input!(f32),
        SampleFormat::I16 => input!(i16),
        SampleFormat::I32 => input!(i32),
        SampleFormat::U16 => input!(u16),
        _ => return Err(UNSUPPORTED.into()),
    }
    .map_err(|_| UNAVAILABLE)?;
    if state.stop.load(Acquire) {
        return Err(INTERRUPTED.into());
    }
    stream.play().map_err(|_| UNAVAILABLE)?;
    Ok(stream)
}

impl super::Device for cpal::Stream {
    fn pump(&mut self) -> Result<(), ()> {
        // CPAL delivers both data and errors asynchronously.
        Ok(())
    }
}

// Fixed scratch space, no lock or allocation on the audio callback. Segment
// handles downmix, resampling, metering and VAD for both kinds of source.
fn push<T: SizedSample>(pipe: &Pipe, data: &[T], rate: u32, channels: usize)
where
    f32: FromSample<T>,
{
    if !data.len().is_multiple_of(channels) {
        return pipe.fail();
    }
    let mut scratch = [0; PACKET_BYTES];
    let samples = PACKET_BYTES / (4 * channels) * channels;
    for chunk in data.chunks(samples) {
        if pipe.failed.load(Acquire) {
            return;
        }
        let bytes = &mut scratch[..chunk.len() * 4];
        for (dst, &sample) in bytes.as_chunks_mut::<4>().0.iter_mut().zip(chunk) {
            *dst = f32::from_sample_(sample).to_ne_bytes();
        }
        pipe.push(bytes, rate, channels);
    }
}

#[cfg(test)]
mod tests {
    use super::super::{Duration, segment::Segment};
    use super::*;

    #[test]
    fn default_alias_and_unique_devices_only() {
        let devices = [
            ("device:1", "USB"),
            ("device:2", "Desk"),
            ("default", "Desk"),
            ("device:3", "USB"),
            ("device:4", " "),
        ];
        let sources =
            microphone_sources(devices.map(|(id, label)| (id.into(), label.into())).into());
        assert_eq!(
            sources,
            [
                (DEFAULT.into(), "Desk".into()),
                ("mic:device:2".into(), "Desk".into())
            ]
        );
    }

    #[test]
    fn interleaved_samples_preserve_frames_and_use_shared_segment() {
        let pipe = Pipe::new();
        // Three channels do not divide the native packet size.
        push(&pipe, &[16384i16; 3 * 700], 44_100, 3);
        push(&pipe, &[32768u16; 3], 44_100, 3);
        push(&pipe, &[i32::MIN; 3], 44_100, 3);
        push(&pipe, &[1.0f32, 0., -1.], 44_100, 3);
        assert_eq!(pipe.queue.len(), 5);
        let mut segment = Segment::new(false);
        while let Some(packet) = pipe.queue.pop() {
            assert!(!segment.feed(&packet, Duration::ZERO).unwrap());
        }
        let (pcm, rate, interrupted) = segment.finish(false).unwrap();
        assert_eq!((rate, interrupted), (44_100, false));
        assert_eq!(&pcm[..700], &[16384; 700]);
        assert_eq!(&pcm[700..], &[0, -32767, 0]);
    }

    #[test]
    fn smart_takeover_keeps_only_the_prefix_before_disconnect() {
        let pipe = Pipe::new();
        push(&pipe, &[16384i16; 960], 48_000, 1);
        let mut segment = Segment::new(true);
        segment
            .feed(&pipe.queue.pop().unwrap(), Duration::ZERO)
            .unwrap();
        segment.manual(Duration::from_millis(20));
        pipe.fail();
        push(&pipe, &[-16384i16; 960], 48_000, 1);
        assert!(pipe.queue.is_empty());
        assert_eq!(
            segment.finish(pipe.failed.load(Acquire)).unwrap(),
            (vec![16384; 960], 48_000, true)
        );
    }

    #[test]
    fn partial_frame_or_queue_overrun_latches_failure() {
        let pipe = Pipe::new();
        push(&pipe, &[0.5f32; 2], 48_000, 2);
        push(&pipe, &[0.25f32], 48_000, 2);
        push(&pipe, &[0.75f32; 2], 48_000, 2);
        assert!(pipe.failed.load(Acquire));
        assert_eq!(pipe.queue.len(), 1);
        let pipe = Pipe::new();
        let capacity = pipe.queue.capacity();
        push(
            &pipe,
            &vec![42i16; capacity * PACKET_BYTES / 4 + 1],
            48_000,
            1,
        );
        assert!(pipe.failed.load(Acquire));
        assert_eq!(pipe.queue.len(), capacity);
    }
}
