//! Local, opt-in measurements. Never print paths, waveform samples or device data.
use super::{Acquire, Control, Duration, Segment, has_speech, packet};
use std::{env, fs, path::Path};

const FRAME: usize = 960;
const FRAMES: usize = 400;
const SAMPLES: usize = FRAME * FRAMES;

fn read(root: &Path, index: usize, kind: &str) -> Vec<f32> {
    let raw = fs::read(root.join(format!("{index}.{kind}"))).expect("fixture unavailable");
    assert_eq!(raw.len(), 4 * SAMPLES);
    let data = raw
        .as_chunks::<4>()
        .0
        .iter()
        .copied()
        .map(f32::from_le_bytes)
        .collect::<Vec<_>>();
    assert!(data.iter().all(|x| x.is_finite()));
    data
}

// Leading/trailing edges are acoustic proxies from the clean track only.
// The capture path receives just the chosen signal.
fn edges(clean: &[f32]) -> (usize, usize) {
    let power = clean
        .as_chunks::<FRAME>()
        .0
        .iter()
        .map(|chunk| chunk.iter().map(|x| x * x).sum::<f32>() / FRAME as f32)
        .collect::<Vec<_>>();
    let threshold = (power.iter().copied().fold(0., f32::max) * 0.0001).max(1e-8);
    (
        power.iter().position(|&x| x > threshold).unwrap() * 20,
        (power.iter().rposition(|&x| x > threshold).unwrap() + 1) * 20,
    )
}

#[derive(Default)]
struct Stats {
    triggers: usize,
    early: usize,
    missed: usize,
    head: usize,
    tail: usize,
    late: usize,
    positive: usize,
    usable: usize,
}
impl Stats {
    fn measure(
        &mut self,
        signal: &[f32],
        reference: Option<(usize, usize)>,
        manual: bool,
    ) -> (usize, usize, usize) {
        let mut segment = Segment::new(true);
        let control = Control::default();
        let mut start = 0;
        let mut end = 0;
        let mut done = false;
        for (i, frame) in signal.as_chunks::<FRAME>().0.iter().enumerate() {
            let now = Duration::from_millis((i as u64 + 1) * 20);
            segment.age(now);
            if manual && i == 5 {
                segment.manual(now);
            }
            done = segment
                .feed(&packet(48000, 1, frame.iter().copied()), now)
                .unwrap()
                || segment.expired(now);
            segment.publish(&control);
            end = (i + 1) * 20;
            if !control.waiting.load(Acquire) && start == 0 {
                start = end;
            }
            if done {
                break;
            }
        }
        let mut from = 0;
        if start > 0 {
            self.triggers += 1;
            let (pcm, rate, broken) = segment
                .finish(false)
                .expect("triggered capture should be audible");
            assert_eq!((rate, broken), (48000, false));
            self.usable += usize::from(has_speech(&pcm, rate));
            from = end - pcm.len() / 48;
            if let Some((on, off)) = reference
                && !manual
            {
                self.early += usize::from(start <= on);
                self.head += usize::from(from > on);
                self.tail += usize::from(end < off);
                self.late += usize::from(!done);
            }
        } else if reference.is_some() {
            self.missed += 1;
        }
        let pcm = signal[..signal.len().min(SAMPLES)]
            .iter()
            .map(|x| (x.clamp(-1., 1.) * 32767.).round() as i16)
            .collect::<Vec<_>>();
        self.positive += usize::from(has_speech(&pcm, 48000));
        (start, from, if done { end } else { 0 })
    }
}

#[test]
#[ignore = "requires local authorized 48kHz mono f32le pairs in LISTEN_VAD_FIXTURES"]
fn authorized_vad_matrix() {
    let root = env::var_os("LISTEN_VAD_FIXTURES").expect("set LISTEN_VAD_FIXTURES");
    let root = Path::new(&root);
    let names = [
        "clean", "mix", "music", "weak", "pause", "effect", "manual", "offset", "delay",
    ];
    let mut stats = names.map(|_| Stats::default());
    for i in 0..4 {
        let clean = read(root, i, "clean");
        let mix = read(root, i, "mix");
        let music = mix
            .iter()
            .zip(&clean)
            .map(|(m, c)| m - c)
            .collect::<Vec<_>>();
        let (on, off) = edges(&clean);
        let mut weak = mix.clone();
        for j in 0..48000 {
            weak[j] = music[j] + clean[j] * 0.08;
        }
        // Insert 600 ms inside a strong syllable near the middle. Keep
        // every clean sample and let the backing run without interruption.
        let power = |j: usize| {
            clean[FRAME * j..FRAME * (j + 1)]
                .iter()
                .map(|x| x * x)
                .sum::<f32>()
        };
        let at = FRAME
            * (160..240)
                .max_by(|a, b| power(*a).total_cmp(&power(*b)))
                .unwrap();
        let mut pause = clean.clone();
        pause.splice(at..at, std::iter::repeat_n(0., 28800));
        for (x, bed) in pause.iter_mut().zip(music.iter().cycle()) {
            *x += bed;
        }
        let mut effect = vec![0.; SAMPLES];
        // Four isolated synthetic transients, varying frequency and duration.
        let len = [5, 10, 20, 40][i] * 48;
        for j in 0..len {
            let phase = std::f32::consts::TAU * (400. + 300. * i as f32) * j as f32 / 48000.;
            effect[48000 + j] = 0.7 * phase.sin() * (1. - j as f32 / len as f32);
        }
        let mut delay = music[..96000].to_vec();
        delay.extend_from_slice(&mix);
        let [
            dry,
            mixed,
            bed,
            soft,
            gap,
            transient,
            manual,
            rotated,
            delayed,
        ] = &mut stats;
        let run = |name: &str,
                   counters: &mut Stats,
                   signal: &[f32],
                   target: Option<(usize, usize)>,
                   takeover: bool| {
            let (trigger, from, end) = counters.measure(signal, target, takeover);
            eprintln!("{name} {i} ref={target:?} trigger={trigger} from={from} end={end}");
            if takeover {
                assert_eq!((trigger, from, end), (120, 0, 0));
            }
        };
        let mut dry_signal = clean.clone();
        dry_signal.resize(SAMPLES + 144000, 0.);
        run("clean", dry, &dry_signal, Some((on, off)), false);
        run("manual", manual, &mix, None, true);
        let mut mixed_signal = mix.clone();
        mixed_signal.extend_from_slice(&music[..144000]);
        run("mix", mixed, &mixed_signal, Some((on, off)), false);
        weak.extend_from_slice(&music[..144000]);
        run("weak", soft, &weak, Some((on, off)), false);
        pause.extend_from_slice(&music[28800..172800]);
        run("pause", gap, &pause, Some((on, off + 600)), false);
        delay.extend_from_slice(&music[..144000]);
        run(
            "delay",
            delayed,
            &delay,
            Some((on + 2000, off + 2000)),
            false,
        );
        run("effect", transient, &effect, None, false);
        let repeated = music
            .iter()
            .copied()
            .cycle()
            .take(30 * 48000)
            .collect::<Vec<_>>();
        run("music", bed, &repeated, None, false);
        let mut shifted = music;
        for _ in 1..80 {
            shifted.rotate_left(4800);
            rotated.measure(&shifted, None, false);
        }
    }
    for (name, s) in names.iter().zip(&stats) {
        eprintln!(
            "{name} triggered={} early={} missed={} head={} tail={} no_end={} recheck={} captured={}",
            s.triggers, s.early, s.missed, s.head, s.tail, s.late, s.positive, s.usable
        );
    }
    for (name, result) in names.iter().zip(&stats) {
        match *name {
            "music" | "effect" => assert_eq!((result.triggers, result.positive), (0, 0), "{name}"),
            // Overlapping stress windows are diagnostic, not independent data.
            "offset" => (),
            _ => {
                assert_eq!(
                    (result.triggers, result.positive, result.usable),
                    (4, 4, 4),
                    "{name}"
                );
                assert_eq!(
                    result.early + result.missed + result.head + result.tail + result.late,
                    0,
                    "{name}"
                );
            }
        }
    }
}
