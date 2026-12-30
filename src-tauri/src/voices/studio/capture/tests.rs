//! Deterministic fixtures only. No enumeration, device, system playback or mic.
use super::{segment::Segment, *};
use std::sync::atomic::AtomicUsize;

fn packet(rate: u32, channels: usize, values: impl IntoIterator<Item = f32>) -> Packet {
    let mut p = Packet {
        bytes: [0; PACKET_BYTES],
        len: 0,
        rate,
        channels,
    };
    for x in values {
        p.bytes[p.len..p.len + 4].copy_from_slice(&x.to_ne_bytes());
        p.len += 4;
    }
    p
}

#[test]
fn no_packets_silence_and_waiting_deadlines() {
    let mut waiting = Segment::new(true);
    let mut manual = Segment::new(false);
    for now in [0, 15, 29] {
        let now = Duration::from_secs(now);
        let silent = packet(48000, 2, [0.; 1920]);
        assert!(!waiting.feed(&silent, now).unwrap());
        assert!(!manual.feed(&silent, now).unwrap());
        assert!(!waiting.expired(now));
    }
    assert!(waiting.expired(Duration::from_secs(30)));
    assert!(!manual.expired(Duration::from_secs(59)));
    assert!(manual.expired(Duration::from_secs(60)));
    assert_eq!(waiting.finish(false).unwrap_err(), "capture_no_speech");
    assert_eq!(manual.finish(false).unwrap_err(), "capture_silent");
    assert_eq!(
        Segment::new(false).finish(false).unwrap_err(),
        "capture_silent"
    );
    assert_eq!(Segment::new(true).finish(true).unwrap_err(), INTERRUPTED);
}

#[test]
fn takeover_keeps_rolling_two_seconds_and_limit_includes_prefix() {
    let mut segment = Segment::new(true);
    let state = Control::default();
    let silence = packet(8_000, 1, [0.; 160]);
    for i in 0..120 {
        segment
            .feed(&silence, Duration::from_millis(20 * i))
            .unwrap();
    }
    let pulse = packet(8000, 1, [0.75; 160]);
    let now = Duration::from_millis(2400);
    segment.feed(&pulse, now).unwrap();
    segment.publish(&state);
    assert!(state.waiting.load(Acquire));
    assert_eq!(state.millis.load(Acquire), 0);
    segment.manual(now);
    segment.manual(now);
    segment.publish(&state);
    assert!(!state.waiting.load(Acquire));
    assert_eq!(state.millis.load(Acquire), 2000);
    assert!(!segment.limited(now + Duration::from_secs(57)));
    assert!(segment.limited(now + Duration::from_secs(58)));
    for i in 1..=2900 {
        assert_eq!(segment.feed(&silence, now).unwrap(), i == 2900);
    }
    assert!(segment.limited(now));
    let (pcm, rate, broken) = segment.finish(false).unwrap();
    assert_eq!((rate, broken, pcm.len()), (8000, false, 480_000));
    assert_eq!(pcm[15_840], 24575);
}

#[test]
fn stereo_levels_rate_ceiling_and_format_change() {
    let mut segment = Segment::new(false);
    let state = Control::default();
    let data = packet(96_000, 2, [1., 0., 1., 0., -1., 1., -1., 1.]);
    segment.feed(&data, Duration::ZERO).unwrap();
    segment.publish(&state);
    assert_eq!(f32::from_bits(state.peak.load(Acquire)), 0.5);
    let other = packet(48_000, 2, [-1.; 4]);
    assert!(segment.feed(&other, Duration::ZERO).is_err());
    assert_eq!(
        segment.finish(true).unwrap(),
        (vec![16384, 0], 48_000, true)
    );
    let mut segment = Segment::new(false);
    assert!(
        segment
            .feed(&packet(44100, 1, [f32::NAN]), Duration::ZERO)
            .is_err()
    );
}

struct Fixture {
    pipe: Arc<Pipe>,
    polls: Arc<AtomicUsize>,
    broken: bool,
}
impl Device for Fixture {
    fn pump(&mut self) -> Result<(), ()> {
        self.polls.fetch_add(1, AcqRel);
        self.pipe.push(&0.5f32.to_ne_bytes(), 48_000, 1);
        if self.broken { Err(()) } else { Ok(()) }
    }
}

#[test]
fn overflow_disconnect_and_clock_discontinuity_preserve_only_prefix() {
    let pipe = Arc::new(Pipe::new());
    for _ in 0..65 {
        pipe.push(&0.5f32.to_ne_bytes(), 48000, 1);
    }
    assert!(pipe.failed.load(Acquire));
    pipe.queue.pop();
    pipe.push(&0.7f32.to_ne_bytes(), 48000, 1);
    assert_eq!(pipe.queue.len(), 63);
    for broken in [false, true] {
        let pipe = Arc::new(Pipe::new());
        let device = Fixture {
            pipe: pipe.clone(),
            polls: Arc::default(),
            broken,
        };
        let mut times = [0, 15].into_iter();
        let result = drive(device, &pipe, &Control::default(), false, || {
            (
                Duration::from_secs(times.next().unwrap()),
                SystemTime::UNIX_EPOCH,
            )
        });
        assert_eq!(result.unwrap(), (vec![16384], 48000, true));
    }
}

#[test]
fn suspend_with_a_paused_monotonic_clock_never_appends_post_wake_audio() {
    let pipe = Arc::new(Pipe::new());
    let polls = Arc::new(AtomicUsize::new(0));
    let device = Fixture {
        pipe: pipe.clone(),
        polls: polls.clone(),
        broken: false,
    };
    let mut times = [(0, 0), (4, 30)].into_iter();
    let output = drive(device, &pipe, &Control::default(), false, || {
        let (millis, seconds) = times.next().unwrap();
        (
            Duration::from_millis(millis),
            SystemTime::UNIX_EPOCH + Duration::from_secs(seconds),
        )
    });
    assert_eq!(polls.load(Acquire), 1);
    assert_eq!(output.unwrap(), (vec![16384], 48000, true));
}

#[test]
fn exclusive_through_drop_stop_once_and_rerecord() {
    fn send<T: Send>() {}
    send::<Capture>();
    let mic = acquire().unwrap();
    assert!(busy());
    let polls = Arc::new(AtomicUsize::new(0));
    let open = || {
        let polls = polls.clone();
        spawn(false, move |pipe, _| {
            Ok(Fixture {
                pipe,
                polls,
                broken: false,
            })
        })
    };
    assert_eq!(open().err().unwrap(), "input_busy");
    drop(mic);
    // A stuck native open must not hold the session lock through Drop.
    let (ready, opened) = std::sync::mpsc::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let blocked = spawn(false, move |pipe, _| {
        ready.send(pipe.clone()).unwrap();
        let _ = wait.recv_timeout(Duration::from_secs(2));
        Ok(Fixture {
            pipe,
            polls: Arc::default(),
            broken: false,
        })
    })
    .unwrap();
    let pipe = opened.recv_timeout(Duration::from_secs(2)).unwrap();
    drop(blocked);
    assert!(busy());
    pipe.push(&0.5f32.to_ne_bytes(), 48_000, 1);
    assert!(pipe.queue.is_empty());
    release.send(()).unwrap();
    let start = Instant::now();
    while busy() {
        assert!(start.elapsed() < Duration::from_secs(2));
        thread::sleep(Duration::from_millis(1));
    }
    for discard in [true, false] {
        let previous = polls.load(Acquire);
        let mut capture = open().unwrap();
        assert!(acquire().is_err());
        assert!(capture.try_finish().is_none());
        let start = Instant::now();
        while capture.meter().1 == 0. {
            assert!(start.elapsed() < Duration::from_secs(2));
            thread::sleep(Duration::from_millis(1));
        }
        if !discard {
            capture.stop();
            capture.stop();
            loop {
                if let Some(result) = capture.try_finish() {
                    assert!(!result.unwrap().2);
                    assert!(!capture.limited());
                    assert!(capture.try_finish().is_none());
                    break;
                }
                assert!(start.elapsed() < Duration::from_secs(2));
                thread::sleep(Duration::from_millis(1));
            }
        }
        drop(capture);
        assert!(!busy());
        let done = polls.load(Acquire);
        assert!(done > previous);
        thread::sleep(Duration::from_millis(15));
        assert_eq!(polls.load(Acquire), done);
    }
}

#[test]
fn expired_wait_rejects_late_manual_takeover_before_polling() {
    let pipe = Arc::new(Pipe::new());
    let polls = Arc::new(AtomicUsize::new(0));
    let device = Fixture {
        pipe: pipe.clone(),
        polls: polls.clone(),
        broken: false,
    };
    let state = Control::default();
    let mut seconds = 0;
    let result = drive(device, &pipe, &state, true, || {
        seconds += 1;
        assert!(seconds <= 30);
        state.manual.store(seconds == 30, Release);
        (Duration::from_secs(seconds), SystemTime::UNIX_EPOCH)
    });
    assert_eq!(result.unwrap_err(), "capture_no_speech");
    assert_eq!(polls.load(Acquire), 29);
}

// Synthetic formant-like pulse train with varying pitch, a weak onset and
// a 400ms internal pause. Stationary tonal backing exercises the VAD, not
// speaker identification or listening quality.
fn probe(backing: f32, voice: bool, effect: bool) -> (Option<usize>, Option<usize>, Output) {
    use std::f32::consts::TAU;
    let mut segment = Segment::new(true);
    let state = Control::default();
    let mut first = None;
    let mut last = None;
    for tick in 0..320 {
        let samples = (0..882).map(|n| {
            let t = (tick * 882 + n) as f32 / 44100.;
            let mut v = backing * ((TAU * 440. * t).sin() + 0.3 * (TAU * 660. * t).sin());
            if effect && tick == 60 && n < 100 {
                v += 0.7 * (TAU * 1100. * t).sin();
            }
            if voice && ((100..145).contains(&tick) || (165..210).contains(&tick)) {
                let phase = TAU * 136. * t + 1.2 * (TAU * 4. * t).sin();
                let level = if tick < 109 { 0.007 } else { 0.15 };
                v += level
                    * (1. + 0.55 * (TAU * 5. * t).sin())
                    * (phase.sin()
                        + 0.65 * (4. * phase).sin()
                        + 0.4 * (11. * phase).sin()
                        + 0.2 * (17. * phase).sin());
            }
            v
        });
        let done = segment
            .feed(
                &packet(44100, 1, samples),
                Duration::from_millis(tick as u64 * 20),
            )
            .unwrap();
        segment.publish(&state);
        if !state.waiting.load(Acquire) {
            first.get_or_insert(tick);
        }
        if done {
            last = Some(tick);
            break;
        }
    }
    (first, last, segment.finish(false))
}

#[test]
fn web_rtc_tone_short_effect_weak_onset_pause_and_tail() {
    for (backing, voice, effect) in [
        (0., false, true),
        (0.025, false, false),
        (0., true, false),
        (0.025, true, false),
    ] {
        let (start, end, result) = probe(backing, voice, effect);
        eprintln!("backing={backing} voice={voice} effect={effect} start={start:?} end={end:?}");
        if voice {
            assert!(matches!(start, Some(100..=140)));
            // Last voiced fixture frame is 209. WebRTC adds hangover on
            // dry audio. The stable backing gets an extra 600ms of grace.
            if backing == 0. {
                assert!(matches!(end, Some(269..=280)));
            } else {
                assert!(matches!(end, Some(299..=305)));
            }
            let (pcm, rate, interrupted) = result.unwrap();
            assert_eq!((rate, interrupted), (44100, false));
            assert!(pcm.len() > 44100 * 4);
            assert!(has_speech(&pcm, rate));
        } else {
            assert!(start.is_none());
            assert_eq!(result.unwrap_err(), "capture_no_speech");
        }
    }
}

#[test]
fn speech_recheck_rejects_invalid_rates_silence_and_short_audio() {
    assert!(!has_speech(&[300; 320], 0));
    assert!(!has_speech(&[300; 320], 192001));
    assert!(!has_speech(&[i16::MAX; 1599], 16_000));
    for rate in [8000, 11025, 16000, 24000, 44100, 48000, 96000, 192000] {
        assert!(!has_speech(&vec![0; rate as usize], rate));
    }
}

#[test]
fn wall_limit_without_packets_is_observable_after_finish() {
    struct Empty;
    impl Device for Empty {
        fn pump(&mut self) -> Result<(), ()> {
            Ok(())
        }
    }
    let state = Arc::new(Control::default());
    let signal = state.clone();
    let worker = thread::spawn(move || {
        let mut seconds = 0;
        drive(Empty, &Pipe::new(), &signal, false, || {
            seconds += 1;
            (Duration::from_secs(seconds), SystemTime::UNIX_EPOCH)
        })
    });
    let mut capture = Capture {
        state,
        worker: Some(worker),
    };
    loop {
        if let Some(result) = capture.try_finish() {
            assert_eq!(result.unwrap_err(), "capture_silent");
            assert!(capture.limited());
            break;
        }
        thread::sleep(Duration::from_millis(3));
    }
}

#[test]
fn idle_device_cannot_deliver_stale_sound_when_switching_to_manual() {
    let mut segment = Segment::new(true);
    segment
        .feed(&packet(48_000, 1, [0.8; 960]), Duration::ZERO)
        .unwrap();
    let now = Duration::from_secs(3);
    segment.age(now);
    segment.manual(now);
    segment.feed(&packet(48_000, 1, [0.5; 100]), now).unwrap();
    assert_eq!(
        segment.finish(false).unwrap(),
        (vec![16384; 100], 48000, false)
    );
}
mod validation;

#[test]
fn system_ids_and_order_survive_independent_source_failures() {
    let outputs = vec![
        ("24:9:original".into(), "A".into()),
        ("12".into(), "B".into()),
    ];
    let inputs = vec![
        ("mic:default".into(), "A".into()),
        ("mic:device:12".into(), "B".into()),
    ];
    let all = merge_sources(Ok(outputs.clone()), inputs.clone()).unwrap();
    assert_eq!(&all[..2], outputs);
    assert_eq!(&all[2..], inputs);
    assert!(outputs.iter().all(|(id, _)| !is_microphone(id)));
    assert!(inputs.iter().all(|(id, _)| is_microphone(id)));
    assert_eq!(merge_sources(Ok(outputs.clone()), vec![]).unwrap(), outputs);
    assert_eq!(
        merge_sources(Err(PERMISSION.into()), inputs.clone()).unwrap(),
        inputs
    );
    assert_eq!(merge_sources(Ok(vec![]), inputs.clone()).unwrap(), inputs);
    assert_eq!(merge_sources(Ok(vec![]), vec![]).unwrap_err(), UNAVAILABLE);
    assert_eq!(
        merge_sources(Err(UNSUPPORTED.into()), vec![]).unwrap_err(),
        UNSUPPORTED
    );
}
