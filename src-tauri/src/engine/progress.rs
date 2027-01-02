//! Bounded-rate progress: drain producer updates, retain per-attempt baselines,
//! and flush the newest aggregate on EOF. No detached forwarding task.
use super::{DownloadActivity, DownloadPhase};
use std::{collections::BTreeMap, time::Duration};
use talechime::{TransferPhase, TransferSnapshot, TransferUpdate};
use tokio::sync::watch;

#[derive(Debug, Clone, Copy)]
pub(crate) struct DownloadMetrics {
    pub downloaded: u64,
    pub bytes_per_second: Option<f64>,
    pub stalled: bool,
    pub activity: Option<DownloadActivity>,
}

/// Five-second byte-progress window, with one-second warm-up and idle expiry.
pub(super) struct RateEstimator {
    samples: std::collections::VecDeque<(Duration, u64)>,
    origin: Option<Duration>,
    last_bytes: u64,
    last_change: Duration,
}
impl RateEstimator {
    pub(super) fn new() -> Self {
        Self {
            samples: [(Duration::ZERO, 0)].into(),
            origin: None,
            last_bytes: 0,
            last_change: Duration::ZERO,
        }
    }
    pub(super) fn sample(&mut self, now: Duration, downloaded: u64) -> DownloadMetrics {
        let now = now.saturating_sub(*self.origin.get_or_insert(now));
        let downloaded = downloaded.max(self.last_bytes);
        if downloaded > self.last_bytes {
            self.last_change = now;
            self.last_bytes = downloaded;
        }
        self.samples.push_back((now, downloaded));
        let cutoff = now.saturating_sub(Duration::from_secs(5));
        while self.samples.len() > 2 && self.samples[1].0 <= cutoff {
            self.samples.pop_front();
        }
        let stalled = now.saturating_sub(self.last_change) >= Duration::from_secs(5);
        let (time, bytes) = self.samples[0];
        let elapsed = now.saturating_sub(time.max(cutoff)).as_secs_f64();
        let bytes_per_second = if downloaded == 0 || now < Duration::from_secs(1) || elapsed <= 0.0
        {
            None
        } else if stalled {
            Some(0.0)
        } else {
            Some((downloaded - bytes) as f64 / elapsed)
        };
        DownloadMetrics {
            downloaded,
            bytes_per_second,
            stalled,
            activity: None,
        }
    }
}

/// Only bounded facts leave the per-file aggregator. A change of focus between
/// two concurrent files is not a handoff.
#[derive(Default, Clone, Copy)]
pub(super) struct TransferSummary {
    pub(super) resumed: bool,
    pub(super) platform_handoff: bool,
    pub(super) platforms: [bool; 3],
}

pub(super) const PLATFORMS: [&str; 3] = ["ModelScope", "GitCode", "Modelers"];

#[derive(Default)]
struct Aggregate {
    samples: BTreeMap<String, TransferUpdate>,
    summary: TransferSummary,
    rate: Option<RateEstimator>,
    transferred: u64,
}

fn priority(file: &TransferUpdate) -> u8 {
    match file.phase {
        TransferPhase::Xet | TransferPhase::Http => 0,
        TransferPhase::Connecting => 1,
        TransferPhase::Verifying => 2,
        TransferPhase::Publishing => 3,
        TransferPhase::Complete => 4,
    }
}

impl Aggregate {
    fn sample<'a>(
        &mut self,
        now: Duration,
        files: &'a TransferSnapshot,
    ) -> Option<(&'a str, DownloadMetrics)> {
        let (name, current) = files.iter().min_by_key(|(_, v)| priority(v))?;
        let mut covered = 0;
        let mut durable = 0;
        let mut verified = 0;
        let mut verifying = 0;
        let mut reset = false;
        for (id, file) in files {
            let previous = self.samples.insert(id.clone(), *file);
            let baseline = match previous {
                Some(old) if old.attempt == file.attempt => old.covered.max(file.baseline),
                Some(old) => {
                    reset |= old.attempt > 0;
                    self.summary.platform_handoff |= old.platform.is_some()
                        && file.platform.is_some()
                        && old.platform != file.platform
                        && file.baseline > 0;
                    file.baseline
                }
                None => file.baseline,
            };
            if file.attempt > 0 && file.covered > file.baseline {
                self.summary.resumed |= file.baseline > 0;
                if let Some(index) = PLATFORMS
                    .iter()
                    .position(|name| Some(*name) == file.platform)
                {
                    self.summary.platforms[index] = true;
                }
            }
            if file.attempt > 0 {
                self.transferred += file.covered.saturating_sub(baseline);
            }
            covered += file.covered;
            durable += file.durable;
            if file.phase == TransferPhase::Verifying {
                verified += file.verified;
                verifying += file.total;
            }
        }
        if reset {
            self.rate = None;
            self.transferred = 0;
        }
        let mut metrics = self
            .rate
            .get_or_insert_with(RateEstimator::new)
            .sample(now, self.transferred);
        let phase = match current.phase {
            TransferPhase::Connecting => DownloadPhase::Connecting,
            TransferPhase::Http | TransferPhase::Xet => DownloadPhase::Transferring,
            TransferPhase::Verifying => DownloadPhase::Verifying,
            TransferPhase::Publishing | TransferPhase::Complete => DownloadPhase::Publishing,
        };
        if metrics.stalled || phase != DownloadPhase::Transferring {
            metrics.bytes_per_second = None;
        }
        metrics.downloaded = covered;
        metrics.activity = Some(DownloadActivity {
            switched: false,
            platform: match current.platform {
                Some("ModelScope") => Some(super::DownloadProvider::ModelScope),
                Some("GitCode") => Some(super::DownloadProvider::GitCode),
                Some("Modelers") => Some(super::DownloadProvider::Modelers),
                _ => None,
            },
            phase,
            received_bytes: if phase == DownloadPhase::Transferring {
                current.network.map(|n| n as f64)
            } else {
                None
            },
            durable_bytes: durable as f64,
            verified_bytes: verified as f64,
            verification_total: verifying as f64,
        });
        Some((name, metrics))
    }
}

pub(super) async fn forward(
    mut rx: watch::Receiver<TransferSnapshot>,
    mut publish: impl FnMut(&str, DownloadMetrics, TransferSummary),
) {
    let mut aggregate = Aggregate::default();
    let started = tokio::time::Instant::now();
    let mut last = Duration::ZERO;
    let mut tick = tokio::time::interval(Duration::from_millis(100));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut dirty = false;
    loop {
        let closed = tokio::select! {
            event = rx.changed() => {
                if event.is_ok() {
                    dirty = true;
                    continue;
                }
                true
            },
            _ = tick.tick() => false,
        };
        let now = started.elapsed();
        if closed || dirty || now.saturating_sub(last) >= Duration::from_secs(1) {
            let snapshot = rx.borrow_and_update().clone();
            if let Some((name, metrics)) = aggregate.sample(now, &snapshot) {
                publish(name, metrics, aggregate.summary);
            }
            dirty = false;
            last = now;
        }
        if closed {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn speed_warms_up_smooths_and_expires_without_new_bytes() {
        let mut rate = RateEstimator::new();
        rate.sample(Duration::ZERO, 0);
        assert!(
            rate.sample(Duration::from_millis(100), 100)
                .bytes_per_second
                .is_none()
        );
        assert_eq!(
            rate.sample(Duration::from_secs(1), 1000).bytes_per_second,
            Some(1000.0)
        );
        assert_eq!(
            rate.sample(Duration::from_secs(2), 2000).bytes_per_second,
            Some(1000.0)
        );
        let stalled = rate.sample(Duration::from_secs(7), 2000);
        assert!(stalled.stalled);
        assert_eq!(stalled.bytes_per_second, Some(0.0));
        let resumed = rate.sample(Duration::from_secs(8), 3000);
        assert!(!resumed.stalled);
        assert!(resumed.bytes_per_second.unwrap() > 0.0);
    }
    #[test]
    fn waiting_and_duplicate_samples_do_not_create_speed_or_regress_bytes() {
        let mut rate = RateEstimator::new();
        rate.sample(Duration::ZERO, 0);
        let waiting = rate.sample(Duration::from_secs(10), 0);
        assert!(waiting.stalled);
        assert!(waiting.bytes_per_second.is_none());
        rate.sample(Duration::from_secs(11), 100);
        let duplicate = rate.sample(Duration::from_secs(11), 90);
        assert_eq!(duplicate.downloaded, 100);
        assert!(duplicate.bytes_per_second.unwrap().is_finite());
    }
    #[test]
    fn network_setup_time_is_excluded_from_rate_warmup() {
        let mut rate = RateEstimator::new();
        assert!(
            rate.sample(Duration::from_secs(20), 0)
                .bytes_per_second
                .is_none()
        );
        assert_eq!(
            rate.sample(Duration::from_secs(21), 1000).bytes_per_second,
            Some(1000.0)
        );
    }
    fn file(phase: TransferPhase, attempt: u32, baseline: u64, covered: u64) -> TransferUpdate {
        TransferUpdate {
            platform: None,
            phase,
            attempt,
            total: 100,
            baseline,
            covered,
            durable: baseline,
            verified: 0,
            network: None,
            output_timeout: false,
        }
    }

    #[test]
    fn empty_window_only_retires_estimates_and_reset_drops_the_old_high_watermark() {
        let mut a = Aggregate::default();
        let mut files = TransferSnapshot::from([("a".into(), file(TransferPhase::Xet, 1, 40, 40))]);
        a.sample(Duration::ZERO, &files).unwrap();
        files.get_mut("a").unwrap().network = Some(123);
        let (_, old) = a.sample(Duration::from_secs(6), &files).unwrap();
        assert_eq!(old.downloaded, 40);
        assert_eq!(old.activity.as_ref().unwrap().received_bytes, Some(123.0));
        assert_eq!(old.bytes_per_second, None);
        assert_eq!(old.activity.unwrap().phase, DownloadPhase::Transferring);
        files.get_mut("a").unwrap().covered = 80;
        let (_, moving) = a.sample(Duration::from_secs(7), &files).unwrap();
        assert_eq!(moving.downloaded, 80);
        assert_eq!(moving.activity.unwrap().durable_bytes, 40.0);
        files.insert("a".into(), file(TransferPhase::Http, 2, 0, 0));
        let (_, reset) = a.sample(Duration::from_secs(8), &files).unwrap();
        assert_eq!(reset.activity.as_ref().unwrap().received_bytes, None);
        assert_eq!(reset.downloaded, 0);
        assert_eq!(reset.bytes_per_second, None);
    }
    #[test]
    fn platform_handoffs_keep_coverage_but_reset_speed_and_provider() {
        let mut a = Aggregate::default();
        for (i, (platform, expected)) in [
            (
                Some("ModelScope"),
                Some(super::super::DownloadProvider::ModelScope),
            ),
            (
                Some("GitCode"),
                Some(super::super::DownloadProvider::GitCode),
            ),
            (
                Some("Modelers"),
                Some(super::super::DownloadProvider::Modelers),
            ),
            (None, None),
        ]
        .into_iter()
        .enumerate()
        {
            let baseline = 10 + 20 * i as u64;
            let mut f = file(TransferPhase::Http, i as u32 + 1, baseline, baseline);
            f.platform = platform;
            let mut files = TransferSnapshot::from([("weight".into(), f)]);
            let (_, m) = a.sample(Duration::from_secs(2 * i as u64), &files).unwrap();
            assert_eq!(m.downloaded, baseline);
            assert_eq!(m.activity.unwrap().platform, expected);
            assert_eq!(m.bytes_per_second, None);
            assert_eq!(a.transferred, 0);
            files.get_mut("weight").unwrap().covered += 20;
            a.sample(Duration::from_secs(2 * i as u64 + 1), &files)
                .unwrap();
            assert_eq!(a.transferred, 20);
            assert!(a.summary.resumed);
            assert_eq!(a.summary.platform_handoff, i > 0);
        }
    }

    #[test]
    fn concurrent_platforms_do_not_count_as_handoffs_or_resumes() {
        let mut a = Aggregate::default();
        let mut first = file(TransferPhase::Http, 1, 0, 10);
        first.platform = Some("ModelScope");
        let second = TransferUpdate {
            platform: Some("GitCode"),
            ..first
        };
        let cached = file(TransferPhase::Complete, 0, 100, 100);
        a.sample(
            Duration::ZERO,
            &TransferSnapshot::from([
                ("one".into(), first),
                ("two".into(), second),
                ("cached".into(), cached),
            ]),
        );
        assert_eq!(a.summary.platforms, [true, true, false]);
        assert!(!a.summary.resumed && !a.summary.platform_handoff);
    }

    #[test]
    fn active_file_takes_precedence_over_local_verification() {
        let mut a = Aggregate::default();
        let mut files = TransferSnapshot::from([
            ("a".into(), file(TransferPhase::Verifying, 1, 0, 100)),
            ("b".into(), file(TransferPhase::Http, 1, 0, 60)),
        ]);
        let (name, m) = a.sample(Duration::ZERO, &files).unwrap();
        assert_eq!(name, "b");
        assert_eq!(m.downloaded, 160);
        files.get_mut("b").unwrap().phase = TransferPhase::Complete;
        let (_, m) = a.sample(Duration::from_secs(1), &files).unwrap();
        assert_eq!(m.activity.unwrap().phase, DownloadPhase::Verifying);
        assert_eq!(m.bytes_per_second, None);
    }

    #[tokio::test]
    async fn bursts_coalesce_and_close_flushes_the_latest_snapshot() {
        let (tx, rx) = watch::channel(TransferSnapshot::new());
        for n in 1..=100 {
            tx.send_modify(|m| {
                m.insert("a".into(), file(TransferPhase::Http, 1, 0, n));
            });
        }
        drop(tx);
        let mut values = Vec::new();
        forward(rx, |_, m, _| values.push(m.downloaded)).await;
        assert_eq!(values.last(), Some(&100));
        assert!(values.len() <= 2);
    }
}
