//! Functional receipts survive telemetry opt-out. Only consented, matching journeys are counted.
use super::{CHANNEL, UpdateState, cache};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io, path::PathBuf};
use tauri::{AppHandle, Manager};

pub(super) const VERSION: &str = env!("CARGO_PKG_VERSION");
pub(super) fn now() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs_f64()
}
fn file(app: &AppHandle, name: &str) -> io::Result<PathBuf> {
    let dir = app.path().app_config_dir().map_err(io::Error::other)?;
    Ok(
        cache::directory(dir.join(format!("updates-v1-{}", CHANNEL.unwrap_or_default())))?
            .join(name),
    )
}
#[derive(Default, Serialize, Deserialize)]
pub(super) struct History {
    pub checked: Option<f64>,
    pub notified: Vec<String>,
}
impl History {
    pub fn modify(app: &AppHandle, edit: impl FnOnce(&mut Self)) -> Self {
        let state = app.state::<UpdateState>();
        let _guard = state
            .history
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut h = Self::get(app);
        edit(&mut h);
        h.write(app);
        h
    }
    pub fn note(&mut self, version: &str) {
        if !self.notified.iter().any(|v| v == version) {
            self.notified.push(version.into());
            if self.notified.len() > 32 {
                self.notified.remove(0);
            }
        }
    }
    pub fn get(app: &AppHandle) -> Self {
        file(app, "history.json")
            .ok()
            .and_then(|p| cache::read(&p))
            .unwrap_or_default()
    }
    pub fn write(&self, app: &AppHandle) {
        if let Ok(p) = file(app, "history.json") {
            let _ = cache::save(&p, self);
        }
    }
}
#[derive(Serialize, Deserialize)]
struct Receipt {
    from: String,
    to: String,
    channel: String,
    at: f64,
}
impl Receipt {
    fn outcome(&self, running: &str) -> Option<bool> {
        if self.channel != CHANNEL.unwrap_or_default()
            || self.from == self.to
            || !release(&self.from)
            || !release(&self.to)
        {
            return None;
        }
        if self.to == running {
            Some(true)
        } else if self.from == running {
            Some(false)
        } else {
            None
        }
    }
}
pub(super) fn prepare(app: &AppHandle, target: &str) -> io::Result<()> {
    cache::save(
        &file(app, "install.json")?,
        &Receipt {
            from: VERSION.into(),
            to: target.into(),
            channel: CHANNEL.unwrap_or_default().into(),
            at: now(),
        },
    )
}
pub(super) fn abort(app: &AppHandle) {
    if let Ok(p) = file(app, "install.json") {
        let _ = fs::remove_file(p);
    }
}
fn consume(path: &std::path::Path) -> Option<Receipt> {
    let receipt = cache::read(path);
    fs::remove_file(path).ok()?;
    receipt
}
pub(super) fn recover(app: &AppHandle) -> Option<bool> {
    let p = file(app, "install.json").ok()?;
    let r = consume(&p)?;
    let success = r.outcome(VERSION)?;
    if success {
        capture(
            app,
            &r.from,
            Some(&r.to),
            "desktop_update_succeeded",
            json!({}),
        );
    }
    Some(success)
}
#[derive(Serialize, Deserialize, Default)]
struct Journey {
    owner: String,
    from: String,
    to: String,
    available: bool,
    viewed: bool,
    downloaded: bool,
    installing: bool,
}
pub(crate) fn reset_analytics(app: &AppHandle) {
    if !super::enabled() {
        return;
    }
    if let Some(state) = app.try_state::<UpdateState>()
        && let Ok(_lock) = state.analytics.lock()
        && let Ok(path) = file(app, "analytics.json")
    {
        let _ = fs::remove_file(path);
    }
}
pub(super) fn event(app: &AppHandle, target: Option<&str>, name: &'static str, extra: Value) {
    capture(app, VERSION, target, name, extra)
}
pub(super) fn release(v: &str) -> bool {
    let (base, rc) = v
        .split_once("-rc.")
        .map_or((v, None), |(b, r)| (b, Some(r)));
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    v.len() <= 64
        && base.split('.').count() == 3
        && base.split('.').all(digits)
        && rc.is_none_or(digits)
}
fn capture(app: &AppHandle, from: &str, target: Option<&str>, name: &'static str, extra: Value) {
    let at = (now() * 1000.0) as u64;
    let Some(mut extra) = fields(name, &extra) else {
        return;
    };
    let state = app.state::<UpdateState>();
    let Ok(_lock) = state.analytics.lock() else {
        return;
    };
    let Ok(path) = file(app, "analytics.json") else {
        return;
    };
    let Some(identity) = crate::telemetry::analytics_identity(app) else {
        let _ = fs::remove_file(path);
        return;
    };
    if !release(from) || !target.is_none_or(release) {
        return;
    }
    if let Some(to) = target {
        let owner = format!("{:x}", Sha256::digest(identity.as_bytes()));
        let mut journeys = cache::read::<Vec<Journey>>(&path).unwrap_or_default();
        if !record(&mut journeys, owner, from, to, name, &mut extra)
            || cache::save(&path, &journeys).is_err()
        {
            return;
        }
        extra["to_version"] = json!(to);
    }
    extra["from_version"] = json!(from);
    extra["update_schema"] = json!(1);
    crate::telemetry::capture_update(app, &identity, name, extra, at);
}

fn fields(name: &str, extra: &Value) -> Option<Value> {
    let keys: &[&str] = match name {
        "desktop_update_available" => &["trigger"],
        "desktop_update_viewed" => &["entry"],
        "desktop_update_download_started"
        | "desktop_update_download_completed"
        | "desktop_update_succeeded" => &[],
        "desktop_update_install_started" => &["package_source"],
        "desktop_update_failed" => &["stage", "reason", "origin"],
        "desktop_update_deferred" => &["stage", "reason"],
        _ => return None,
    };
    let mut out = json!({});
    for &key in keys {
        let allowed: &[&str] = match key {
            "trigger" => &["automatic", "manual"],
            "entry" => &["settings", "direct", "notification"],
            "package_source" => &["cache", "fresh"],
            "origin" => &["check", "cache", "transfer", "install"],
            "stage" if name == "desktop_update_deferred" => &["available", "download", "ready"],
            "reason" if name == "desktop_update_deferred" => &["cancel_download", "later"],
            "stage" => &["check", "download", "verify", "storage", "install"],
            "reason" => &[
                "network",
                "timeout",
                "manifest",
                "signature",
                "space",
                "permission",
                "io",
                "installer",
                "other",
            ],
            _ => return None,
        };
        let value = extra[key].as_str()?;
        if !allowed.contains(&value) {
            return None;
        }
        out[key] = json!(value);
    }
    Some(out)
}

fn record(
    all: &mut Vec<Journey>,
    owner: String,
    from: &str,
    to: &str,
    name: &str,
    extra: &mut Value,
) -> bool {
    all.retain(|j| j.owner == owner && j.from == from);
    let mut j = all
        .iter()
        .position(|j| j.to == to)
        .map(|i| all.remove(i))
        .unwrap_or_else(|| Journey {
            owner,
            from: from.into(),
            to: to.into(),
            ..Default::default()
        });
    let send = match name {
        "desktop_update_available" => !std::mem::replace(&mut j.available, true),
        "desktop_update_viewed" => !std::mem::replace(&mut j.viewed, true),
        "desktop_update_download_started" => {
            extra["retry"] = json!(j.downloaded);
            j.downloaded = true;
            true
        }
        "desktop_update_install_started" => {
            j.installing = true;
            true
        }
        "desktop_update_succeeded" => std::mem::take(&mut j.installing),
        "desktop_update_failed" if extra["origin"] == "install" => {
            j.installing = false;
            true
        }
        _ => true,
    };
    all.push(j);
    if all.len() > 32 {
        all.remove(0);
    }
    send
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn limited_properties_and_continuous_consent() {
        let mut paths = Vec::new();
        let mut props = fields(
            "desktop_update_available",
            &json!({"trigger":"manual","url":"private"}),
        )
        .unwrap();
        assert_eq!(props, json!({"trigger":"manual"}));
        assert!(fields("desktop_update_viewed", &json!({"entry":"private"})).is_none());
        assert!(fields("other", &json!({})).is_none());
        let mut apply = |owner: &str, to: &str, name: &str| {
            record(&mut paths, owner.into(), "1.0.0", to, name, &mut props)
        };
        for event in ["desktop_update_available", "desktop_update_viewed"] {
            assert!(apply("a", "2", event));
            assert!(apply("a", "3", event));
            assert!(!apply("a", "2", event));
        }
        assert!(apply("a", "2", "desktop_update_install_started"));
        assert!(!apply("b", "2", "desktop_update_succeeded"));
        assert!(apply("b", "2", "desktop_update_install_started"));
        assert!(apply("b", "2", "desktop_update_succeeded"));
        assert!(!apply("b", "2", "desktop_update_succeeded"));
        for retry in [false, true] {
            assert!(record(
                &mut paths,
                "b".into(),
                "1.0.0",
                "2",
                "desktop_update_download_started",
                &mut props
            ));
            assert_eq!(props["retry"], retry);
        }
    }
    #[test]
    fn receipts_are_consumed_once_even_if_invalid() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("receipt");
        fs::write(&path, b"{").unwrap();
        assert!(consume(&path).is_none());
        assert!(!path.exists());
        cache::save(
            &path,
            &Receipt {
                from: "1.0.0".into(),
                to: "2.0.0".into(),
                channel: CHANNEL.unwrap_or_default().into(),
                at: 1.0,
            },
        )
        .unwrap();
        assert_eq!(consume(&path).unwrap().outcome("2.0.0"), Some(true));
        assert!(consume(&path).is_none());
        let mut h = History::default();
        h.note("1");
        h.note("1");
        h.note("2");
        assert_eq!(h.notified, ["1", "2"]);
    }
    #[test]
    fn require_matching_restart() {
        let mut r = Receipt {
            from: "1.0.0".into(),
            to: "1.1.0".into(),
            channel: CHANNEL.unwrap_or_default().into(),
            at: 0.0,
        };
        assert_eq!(r.outcome("1.1.0"), Some(true));
        assert_eq!(r.outcome("1.0.0"), Some(false));
        assert_eq!(r.outcome("1.2.0"), None);
        r.channel = "other".into();
        assert_eq!(r.outcome("1.1.0"), None);
        assert!(release("1.0.1-rc.2"));
        assert!(!release("1.0.1+private"));
        assert!(!release("user/path"));
    }
}
