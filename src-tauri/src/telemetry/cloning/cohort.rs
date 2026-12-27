//! Bounded seven-day state. Store only installation-scoped keys, never the
//! original library identifiers, media position, voice fingerprint or text.
use super::*;
use crate::chapter_audio::listening::Spoken;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

const LIMIT: usize = 128;
const RECEIPTS: usize = 64;
const MILESTONE: f64 = 300_000.0;

pub(super) fn key(scope: &str, value: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest([scope.as_bytes(), b"\0", value.as_bytes()].concat())
    )
}
fn day(ms: u64) -> u64 {
    (ms + 8 * 3_600_000) / DAY
}
fn target(narrator: bool) -> &'static str {
    if narrator { "narrator" } else { "character" }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct State {
    pub schema: u8,
    pub owner: String,
    pub reopened: bool,
    pub started: Option<u64>,
    active: Option<Group>,
}

#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Group {
    first: String,
    members: BTreeMap<String, Member>,
    totals: [Total; 2],
    recent: VecDeque<Receipt>,
    floor: u64,
}
#[derive(Clone, Serialize, Deserialize)]
struct Member {
    entry: CloneEntry,
    recordings: BTreeSet<String>,
    generated: bool,
    heard: Option<FirstPlay>,
}

#[derive(Clone, Serialize, Deserialize)]
struct FirstPlay {
    project: String,
    chapter: String,
    day: u64,
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Total {
    elapsed_ms: f64,
    chapter: bool,
    book: bool,
    return_day: bool,
}
#[derive(Clone, Serialize, Deserialize)]
struct Receipt {
    session: String,
    seq: u32,
}

impl State {
    pub fn new(owner: String, reopened: bool) -> Self {
        Self {
            schema: 1,
            owner,
            reopened,
            started: None,
            active: None,
        }
    }
    pub fn tracking(&self) -> bool {
        self.active.is_some()
    }
    pub fn expire(&mut self, now: u64) -> bool {
        if self
            .started
            .is_some_and(|t| now >= t.saturating_add(WINDOW))
        {
            self.started = Some(0);
            return self.active.take().is_some();
        }
        false
    }
    pub fn valid(&self) -> bool {
        self.schema == 1
            && match (&self.active, self.started) {
                (None, None | Some(0)) => true,
                (Some(group), Some(t)) => {
                    t > 0
                        && t < u64::MAX - WINDOW
                        && group.members.contains_key(&group.first)
                        && group.members.len() <= LIMIT
                        && group.recent.len() <= RECEIPTS
                        && group.floor < t + WINDOW
                        && group
                            .members
                            .values()
                            .all(|m| (1..=LIMIT).contains(&m.recordings.len()))
                        && group
                            .totals
                            .iter()
                            .all(|s| (0.0..=MILESTONE).contains(&s.elapsed_ms))
                }
                _ => false,
            }
    }
    pub fn handle(&mut self, at: u64, signal: Signal, spoken: Option<Spoken>) -> Vec<Outcome> {
        let mut out = vec![];
        match signal {
            Signal::Created { voice, creation } => {
                let entry = creation.entry;
                let asset = key(&self.owner, &voice.id);
                let first = self.started.is_none();
                if first {
                    self.started = Some(at);
                    self.active = Some(Group {
                        first: asset.clone(),
                        ..Group::default()
                    });
                }
                if let Some(group) = &mut self.active {
                    if group.members.contains_key(&asset) {
                        return out;
                    }
                    if group.members.len() < LIMIT {
                        let recordings = BTreeSet::from([key(&asset, &voice.fingerprint)]);
                        group.members.insert(
                            asset,
                            Member {
                                entry,
                                recordings,
                                generated: false,
                                heard: None,
                            },
                        );
                    }
                }
                out.push(Outcome::new(
                    "voice_created",
                    creation.fields(first, self.reopened),
                ));
            }
            Signal::Version(voice) => {
                let asset = key(&self.owner, &voice.id);
                if let Some(m) = self.active.as_mut().and_then(|g| g.members.get_mut(&asset))
                    && m.recordings.len() < LIMIT
                {
                    m.recordings.insert(key(&asset, &voice.fingerprint));
                }
            }
            Signal::Applied {
                voice,
                narrator,
                confirmed,
            } => {
                if let Some((member, first)) = self.member(&voice) {
                    out.push(Outcome::new(
                        "voice_clone_applied",
                        json!({
                            "entry": member.entry,
                            "target": target(narrator),
                            "route_confirmed": confirmed,
                            "first_in_cohort": first,
                        }),
                    ));
                }
            }
            Signal::Generated {
                voice,
                narrator,
                model,
                device,
            } => {
                if let Some((member, first)) = self.member(&voice)
                    && !member.generated
                {
                    member.generated = true;
                    out.push(Outcome::new(
                        "voice_clone_synthesis_completed",
                        json!({
                            "target": target(narrator),
                            "model": model,
                            "device": device,
                            "first_in_cohort": first,
                        }),
                    ));
                }
            }
            Signal::Played(span) => {
                if let (Some(group), Some(t0)) = (&mut self.active, self.started) {
                    group.play(&self.owner, t0, span, spoken, &mut out);
                }
            }
        }
        out
    }
    fn member(&mut self, voice: &Voice) -> Option<(&mut Member, bool)> {
        let asset = key(&self.owner, &voice.id);
        let group = self.active.as_mut()?;
        let member = group.members.get_mut(&asset)?;
        member
            .recordings
            .contains(&key(&asset, &voice.fingerprint))
            .then_some((member, asset == group.first))
    }
}
impl Group {
    fn play(
        &mut self,
        owner: &str,
        t0: u64,
        span: CloneListeningSpan,
        spoken: Option<Spoken>,
        out: &mut Vec<Outcome>,
    ) {
        let end = span.ended_at as u64;
        if end <= t0 || end <= self.floor {
            return;
        }
        let session = key(owner, &span.session);
        let start = t0.max(self.floor);
        let index = self.recent.iter().position(|r| r.session == session);
        if let Some(i) = index {
            let r = &self.recent[i];
            if span.sequence <= r.seq {
                return;
            }
            self.recent.remove(i);
        }
        // The desktop has one chapter player. During a takeover both audio
        // elements may finish a tick, but wall time can only be heard once.
        self.floor = end;
        self.recent.push_back(Receipt {
            session,
            seq: span.sequence,
        });
        if self.recent.len() > RECEIPTS {
            self.recent.pop_front();
        }
        let duration = spoken
            .as_ref()
            .map(|row| row.duration_ms)
            .unwrap_or_default();
        let wall = span
            .elapsed_ms
            .min((span.end_ms - span.start_ms) / span.rate);
        // Intersect both the actual media and the cohort window, in wall time.
        let from = (span.ended_at - wall).max(start as f64);
        let until = (span.ended_at - (span.end_ms - duration).max(0.) / span.rate)
            .min((t0 + WINDOW) as f64);
        let valid = duration.is_finite() && duration > span.start_ms && until > from;
        let asset = spoken
            .as_ref()
            .and_then(|s| s.reference.as_ref())
            .and_then(|(id, fp)| {
                let asset = key(owner, id);
                self.members
                    .get(&asset)?
                    .recordings
                    .contains(&key(&asset, fp))
                    .then_some(asset)
            });
        if index.is_none() {
            let coverage = if !valid {
                "unknown"
            } else if asset.is_some() {
                "matched"
            } else {
                "other"
            };
            out.push(Outcome::new(
                "voice_clone_attribution_checked",
                json!({"coverage":coverage}),
            ));
        }
        let (Some(spoken), Some(asset)) = (spoken, asset) else {
            return;
        };
        if !valid {
            return;
        }
        let project = key(owner, &spoken.project);
        let chapter = key(&project, &spoken.chapter);
        let date = day(end);
        let Some(member) = self.members.get_mut(&asset) else {
            return;
        };
        let first = member.heard.get_or_insert_with(|| FirstPlay {
            project: project.clone(),
            chapter: chapter.clone(),
            day: date,
        });
        let bucket = match date.saturating_sub(day(t0)) {
            0 => "d0",
            1..=6 => "d1_6",
            _ => "later",
        };
        for (scope, total) in ["first", "any"].into_iter().zip(&mut self.totals) {
            if scope == "first" && asset != self.first {
                continue;
            }
            let props = json!({
                "scope": scope,
                "day_bucket": bucket,
                "target": target(spoken.narrator),
            });
            let previous = total.elapsed_ms;
            total.elapsed_ms = (previous + (until - from)).min(MILESTONE);
            if previous == 0. {
                out.push(Outcome::new("voice_clone_listening_started", props.clone()));
            }
            if previous < MILESTONE && total.elapsed_ms >= MILESTONE {
                out.push(Outcome::new(
                    "voice_clone_listening_milestone",
                    props.clone(),
                ));
            }
            for (reuse, yes, done) in [
                (
                    "chapter",
                    first.project == project && first.chapter != chapter,
                    &mut total.chapter,
                ),
                ("book", first.project != project, &mut total.book),
                ("return_day", date > first.day, &mut total.return_day),
            ] {
                if yes && !*done {
                    *done = true;
                    let mut fields = props.clone();
                    fields["reuse"] = json!(reuse);
                    out.push(Outcome::new("voice_clone_reused", fields));
                }
            }
        }
    }
}
