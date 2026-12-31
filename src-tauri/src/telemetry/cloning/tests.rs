use super::{
    cohort::{State, key},
    worker::Local,
    *,
};
use crate::chapter_audio::listening::Spoken;
use std::sync::atomic::{AtomicBool, Ordering};

const T: u64 = 1_800_000_000_000;
const S: &str = "5f7d4795-4add-4662-8c15-b8a9ad77f911";
const A: &str = "private-voice-A";
const B: &str = "private-voice-B";
const FP: &str = "private-WAV-fingerprint";

fn new() -> State {
    State::new(key("app", "private-install"), false)
}

fn consented_facts() -> CloneSaveFacts {
    serde_json::from_value(json!({
        "quality": "good", "retry_bucket": "0", "first_attempt_accepted": false
    }))
    .unwrap()
}

fn create(state: &mut State, id: &str, at: u64) -> Vec<Outcome> {
    state.handle(
        at,
        Signal::Created {
            voice: Voice::new(id, FP),
            creation: Creation {
                entry: CloneEntry::Library,
                source: "mic",
                processed: false,
                previewed: false,
                facts: Some(consented_facts()),
            },
        },
        None,
    )
}

fn span(seq: u32, at: u64) -> CloneListeningSpan {
    CloneListeningSpan {
        session: S.into(),
        sequence: seq,
        run_id: "private-run".into(),
        media_id: "private-media".into(),
        unit_index: 1,
        start_ms: 0.,
        end_ms: 2000.,
        elapsed_ms: 2000.,
        ended_at: at as f64,
        rate: 1.,
    }
}

fn spoken(id: &str, fp: &str) -> Spoken {
    Spoken {
        project: "private-project".into(),
        chapter: "private-chapter".into(),
        narrator: false,
        duration_ms: 2000.,
        reference: Some((id.into(), fp.into())),
    }
}

fn play(state: &mut State, span: CloneListeningSpan, spoken: Option<Spoken>) -> Vec<Outcome> {
    let at = span.ended_at as u64;
    assert!(span.valid(at));
    state.expire(at);
    state.handle(at, Signal::Played(span), spoken)
}

fn count(items: &[Outcome], name: &str, scope: &str) -> usize {
    items
        .iter()
        .filter(|item| item.name == name && item.fields["scope"] == scope)
        .count()
}
const START: &str = "voice_clone_listening_started";
const FIVE: &str = "voice_clone_listening_milestone";
const REUSE: &str = "voice_clone_reused";

#[test]
fn later_voice_never_credits_first_and_new_versions_require_a_publication() {
    let mut state = new();
    let first = create(&mut state, A, T);
    assert_eq!(first[0].fields["first_in_cohort"], true);
    assert_eq!(first[0].fields["save_path"], "direct");
    assert!(create(&mut state, A, T + 1).is_empty());
    assert_eq!(
        create(&mut state, B, T + 2)[0].fields["first_in_cohort"],
        false
    );
    let events = play(&mut state, span(1, T + 3000), Some(spoken(B, FP)));
    assert_eq!(count(&events, START, "any"), 1);
    assert_eq!(count(&events, START, "first"), 0);
    assert_eq!(events[0].fields["coverage"], "matched");
    assert!(
        play(
            &mut state,
            span(2, T + 5000),
            Some(spoken(A, "private-other"))
        )
        .is_empty()
    );
    assert!(
        play(
            &mut state,
            span(3, T + 7000),
            Some(spoken("same-display-name", FP))
        )
        .is_empty()
    );
    state.handle(
        T + 7100,
        Signal::Version(Voice::new(A, "private-other")),
        None,
    );
    let events = play(
        &mut state,
        span(4, T + 10_000),
        Some(spoken(A, "private-other")),
    );
    assert_eq!(count(&events, START, "first"), 1);
    assert_eq!(count(&events, START, "any"), 0);
    assert_eq!(events[0].fields["target"], "character");
    assert!(!serde_json::to_string(&state).unwrap().contains("private"));
}

#[test]
fn unknown_preset_and_bad_media_do_not_turn_into_voice_playback() {
    let mut state = new();
    create(&mut state, A, T);
    for (i, (spoken, expected)) in [
        (None, "unknown"),
        (
            Some(Spoken {
                reference: None,
                ..spoken(A, FP)
            }),
            "other",
        ),
        (Some(spoken(A, "not-published")), "other"),
        (
            Some(Spoken {
                duration_ms: 0.,
                ..spoken(A, FP)
            }),
            "unknown",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        let next = || CloneListeningSpan {
            session: uuid::Uuid::from_u128(100 + i as u128).to_string(),
            ..span(1, T + 3000 * (i + 1) as u64)
        };
        let events = play(&mut state, next(), spoken);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].name, "voice_clone_attribution_checked");
        assert_eq!(events[0].fields["coverage"], expected);
        assert!(play(&mut state, next(), Some(self::spoken(A, FP))).is_empty());
    }
}

#[test]
fn media_intersection_rate_receipts_replay_and_restart_limit_the_five_minute_total() {
    let temp = tempfile::tempdir().unwrap();
    let local = Local {
        path: temp.path().join("cohort.json"),
        io: Default::default(),
    };
    let live = AtomicBool::new(true);
    let mut state = new();
    create(&mut state, A, T);
    // Only the first 1000 media ms exist. At 2x that is 500 ms.
    let fast = || CloneListeningSpan {
        rate: 2.,
        elapsed_ms: 1000.,
        ..span(1, T + 1000)
    };
    let clip = || {
        Some(Spoken {
            duration_ms: 1000.,
            ..spoken(A, FP)
        })
    };
    play(&mut state, fast(), clip());
    assert!(local.save(&live, &state));
    let mut state = local.load(state.owner, false).unwrap();
    assert!(play(&mut state, fast(), clip()).is_empty());
    // Repeating the same recording naturally advances both totals.
    for seq in 2..=150 {
        let events = play(
            &mut state,
            span(seq, T + seq as u64 * 2000),
            Some(spoken(A, FP)),
        );
        assert!(events.is_empty());
    }
    let short = CloneListeningSpan {
        end_ms: 1499.,
        elapsed_ms: 1499.,
        ..span(151, T + 301499)
    };
    assert!(play(&mut state, short, Some(spoken(A, FP))).is_empty());
    let next = || CloneListeningSpan {
        end_ms: 1.,
        elapsed_ms: 1.,
        ..span(152, T + 301500)
    };
    let milestones = play(&mut state, next(), Some(spoken(A, FP)));
    assert_eq!(count(&milestones, FIVE, "first"), 1);
    assert_eq!(count(&milestones, FIVE, "any"), 1);
    assert!(local.save(&live, &state));
    let mut state = local.load(state.owner, false).unwrap();
    assert!(play(&mut state, next(), Some(spoken(A, FP))).is_empty());
    assert!(play(&mut state, span(153, T + 304000), Some(spoken(A, FP))).is_empty());
    assert!(
        !std::fs::read_to_string(&local.path)
            .unwrap()
            .contains("private")
    );
    live.store(false, Ordering::Release);
    local.clear();
    assert!(!local.save(&live, &state));
    assert!(!local.path.exists());
    let mut reset = local.load(state.owner, true).unwrap();
    assert!(!reset.tracking());
    assert_eq!(
        create(&mut reset, B, T + 305000)[0].fields["cohort_reopened"],
        true
    );
}

#[test]
fn reuse_is_per_voice_and_shanghai_calendar_day_with_exclusive_seven_day_end() {
    let mut state = new();
    let midnight = T / DAY * DAY + 16 * 3_600_000;
    let t0 = midnight - 6000;
    create(&mut state, A, t0);
    create(&mut state, B, t0 + 1);
    play(&mut state, span(1, t0 + 2500), Some(spoken(A, FP)));
    let second = || {
        Some(Spoken {
            chapter: "chapter2".into(),
            ..spoken(A, FP)
        })
    };
    let book = |id| {
        Some(Spoken {
            project: "book2".into(),
            ..spoken(id, FP)
        })
    };
    let e = play(&mut state, span(2, t0 + 4500), second());
    assert_eq!(count(&e, REUSE, "first"), 1);
    assert_eq!(e[0].fields["reuse"], "chapter");
    assert!(play(&mut state, span(3, midnight + 1000), book(B)).is_empty());
    let e = play(&mut state, span(4, midnight + 3000), book(A));
    for scope in ["first", "any"] {
        assert_eq!(count(&e, REUSE, scope), 2);
    }
    assert!(e.iter().all(|e| e.fields["day_bucket"] == "d1_6"));
    assert!(play(&mut state, span(5, t0 + WINDOW - 1), book(A)).is_empty());
    assert!(play(&mut state, span(6, t0 + WINDOW), book(A)).is_empty());
    assert!(!state.tracking());
    assert_eq!(state.started, Some(0));
    assert_eq!(
        create(&mut state, "later", t0 + WINDOW + 10)[0].fields["first_in_cohort"],
        false
    );
    assert!(!state.tracking());
}

#[test]
fn spans_reject_seeks_stalls_forged_clock_and_unbounded_input() {
    let mut s = span(1, T);
    assert!(s.valid(T));
    assert!(!s.valid(T - 1));
    assert!(!s.valid(T + 10001));
    s.end_ms = 9000.;
    assert!(!s.valid(T));
    s.end_ms = 2000.;
    s.elapsed_ms = 2001.;
    assert!(!s.valid(T));
    s.elapsed_ms = 2000.;
    s.start_ms = f64::NAN;
    assert!(!s.valid(T));
    s.start_ms = 0.;
    s.run_id = "a".repeat(129);
    assert!(!s.valid(T));
}

#[test]
fn committed_outcomes_are_scoped_finite_and_synthesis_is_once_per_voice() {
    let mut state = new();
    let mut events = create(&mut state, A, T);
    let applied = || Signal::Applied {
        voice: Voice::new(A, FP),
        narrator: true,
        confirmed: true,
    };
    events.extend(state.handle(T + 1, applied(), None));
    let generated = || Signal::Generated {
        voice: Voice::new(A, FP),
        narrator: true,
        model: model_code("qwen", "private-model"),
        device: "Metal",
    };
    events.extend(state.handle(T + 2, generated(), None));
    assert!(state.handle(T + 3, generated(), None).is_empty());
    assert_eq!(events[1].name, "voice_clone_applied");
    assert_eq!(events[2].name, "voice_clone_synthesis_completed");
    assert_eq!(events[2].fields["model"], "other");
    for e in events {
        assert_eq!(e.fields["clone_schema"], 1);
        assert_eq!(e.fields["first_in_cohort"], true);
        assert!(!e.fields.to_string().contains("private"));
    }
}

#[tokio::test]
async fn real_consent_gate_excludes_disabled_periods_and_never_replays_pending_events() {
    use crate::telemetry::{PostHogConfig, TelemetryPreferences, TelemetryState, build_payload};
    use std::sync::Arc;
    let tmp = tempfile::tempdir().unwrap();
    let db = crate::database::open(&tmp.path().join("test.sqlite"))
        .await
        .unwrap();
    let path = tmp.path().join("local.json");
    let mut prefs = TelemetryPreferences {
        analytics_enabled: true,
        internal_install: false,
        error_reporting_enabled: true,
        install_id: Some("installation".into()),
        prompted: true,
        error_epoch: None,
    };
    let config = PostHogConfig {
        api_key: "example".into(),
        host: "https://invalid.test".into(),
    };
    let service = Service::new(db, path.clone());
    let created = |id: &str| Signal::Created {
        voice: Voice::new(id, FP),
        creation: Creation {
            entry: CloneEntry::Setup,
            source: "file",
            processed: true,
            previewed: true,
            facts: Some(consented_facts()),
        },
    };
    for state in [
        TelemetryState::new(false, false, None, &prefs),
        TelemetryState::new(true, false, Some(config.clone()), &prefs),
    ] {
        let state = Arc::new(state);
        service.configure(&state, &prefs, false);
        service.submit(created(A));
        assert!(state.pop_next().is_none() && !path.exists());
    }
    let state = Arc::new(TelemetryState::new(false, false, Some(config), &prefs));
    service.configure(&state, &prefs, false);
    service.submit(created(A));
    wait(&state, 1).await;
    assert!(path.exists());
    state.capture(crate::telemetry::Failure::Assistant(
        crate::ai::RunFailure::Timeout,
    ));
    prefs.analytics_enabled = false;
    service.sync(&state, &prefs);
    assert!(!path.exists());
    assert!(state.next_report().is_some());
    assert!(state.pop_next().is_none());
    service.submit(created("private-disabled"));
    prefs.analytics_enabled = true;
    service.sync(&state, &prefs);
    service.submit(Signal::Applied {
        voice: Voice::new(A, FP),
        narrator: true,
        confirmed: true,
    });
    service.submit(created(B));
    wait(&state, 1).await;
    let (message, installation, _) = state.pop_next().unwrap();
    let payload = build_payload("example", &installation, message, false);
    assert_eq!(payload["event"], "voice_created");
    assert_eq!(payload["properties"]["first_in_cohort"], true);
    assert_eq!(payload["properties"]["cohort_reopened"], true);
    assert_eq!(payload["properties"]["save_path"], "previewed");
    assert!(payload["timestamp"].as_str().unwrap().ends_with('Z'));
    assert!(!payload.to_string().contains("private"));
    prefs.error_reporting_enabled = false;
    service.sync(&state, &prefs);
    service.submit(Signal::Applied {
        voice: Voice::new(B, FP),
        narrator: true,
        confirmed: true,
    });
    wait(&state, 1).await;
    assert_eq!(state.pop_next().unwrap().0.event, "voice_clone_applied");
    assert!(state.pop_next().is_none());
    prefs.analytics_enabled = false;
    service.sync(&state, &prefs);
    assert!(!path.exists());
}

#[test]
fn overlapping_takeovers_and_evicted_receipts_do_not_double_count_wall_time() {
    let mut state = new();
    create(&mut state, A, T);
    let tick = |i: u128, at: u64| CloneListeningSpan {
        session: uuid::Uuid::from_u128(i).to_string(),
        ..span(1, at)
    };
    for i in 1..=150 {
        // First 2000 ms and then only 1000 new ms per takeover.
        let events = play(
            &mut state,
            tick(i, T + 1000 + 1000 * i as u64),
            Some(spoken(A, FP)),
        );
        assert_eq!(count(&events, FIVE, "first"), 0);
    }
    assert!(play(&mut state, tick(1, T + 2000), Some(spoken(A, FP))).is_empty());
    for i in 151..=299 {
        let events = play(
            &mut state,
            tick(i, T + 1000 + 1000 * i as u64),
            Some(spoken(A, FP)),
        );
        assert_eq!(count(&events, FIVE, "first"), usize::from(i == 299));
    }
}

async fn wait(state: &crate::telemetry::TelemetryState, count: usize) {
    tokio::time::timeout(std::time::Duration::from_secs(20), async {
        while state.inner.lock().unwrap().queue.len() < count {
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
}

/// Exercise the actual inbox, SQLite resolver, privacy gate and payload
/// builder with the committed WAV fixture from chapter_audio::store.
pub(crate) async fn assert_played_version(
    db: &sea_orm::DatabaseConnection,
    run: &str,
    index: u32,
    media: &str,
) {
    use crate::telemetry::{PostHogConfig, TelemetryPreferences, TelemetryState, build_payload};
    use std::sync::Arc;
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("group.json");
    let mut prefs = TelemetryPreferences {
        analytics_enabled: true,
        install_id: Some("installation".into()),
        ..Default::default()
    };
    let config = PostHogConfig {
        api_key: "example".into(),
        host: "https://invalid.test".into(),
    };
    let telemetry = Arc::new(TelemetryState::new(false, false, Some(config), &prefs));
    let service = Service::new(db.clone(), path.clone());
    service.configure(&telemetry, &prefs, false);
    let version = |c: &str| Voice::new("voice-a", &c.repeat(64));
    service.submit(Signal::Created {
        voice: version("a"),
        creation: Creation {
            entry: CloneEntry::Project,
            source: "file",
            processed: false,
            previewed: false,
            facts: None,
        },
    });
    service.submit(Signal::Version(version("c")));
    service.submit(Signal::Applied {
        voice: version("a"),
        narrator: false,
        confirmed: true,
    });
    service.submit(Signal::Generated {
        voice: version("c"),
        narrator: false,
        model: model_code("qwen", "1.7b-base"),
        device: "Cpu",
    });
    wait(&telemetry, 3).await;
    tokio::time::sleep(std::time::Duration::from_millis(15)).await;
    let end = now_ms();
    let played = || {
        Signal::Played(CloneListeningSpan {
            run_id: run.into(),
            unit_index: index,
            media_id: media.into(),
            elapsed_ms: 10.,
            end_ms: 10.,
            ..span(1, end)
        })
    };
    service.submit(played());
    service.submit(played());
    // A second applied receipt is a barrier after the repeated callback.
    service.submit(Signal::Applied {
        voice: version("a"),
        narrator: false,
        confirmed: false,
    });
    wait(&telemetry, 7).await;
    let mut events = Vec::new();
    while let Some((item, id, _)) = telemetry.pop_next() {
        let payload = build_payload("example", &id, item, false);
        for private in [media, "voice-a", "cccccccccccc", S] {
            assert!(!payload.to_string().contains(private));
        }
        events.push(payload);
    }
    assert_eq!(events.len(), 7);
    assert_eq!(events[0]["event"], "voice_created");
    assert_eq!(events[1]["event"], "voice_clone_applied");
    assert_eq!(events[2]["event"], "voice_clone_synthesis_completed");
    assert_eq!(events[3]["properties"]["coverage"], "matched");
    for (item, scope) in events[4..6].iter().zip(["first", "any"]) {
        assert_eq!(item["event"], START);
        assert_eq!(item["properties"]["scope"], scope);
        assert_eq!(item["properties"]["target"], "character");
    }
    assert_eq!(events[6]["event"], "voice_clone_applied");
    prefs.analytics_enabled = false;
    service.sync(&telemetry, &prefs);
    assert!(!path.exists());
}
