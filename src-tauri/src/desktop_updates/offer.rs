use super::{RELEASES, Update};
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Serialize, specta::Type, Default)]
pub(crate) struct Highlights {
    items: Vec<String>,
    notice: String,
}
#[derive(Clone, Serialize, specta::Type)]
pub(crate) struct UpdateOffer {
    pub(super) version: String,
    notes: String,
    release_url: String,
    published: Option<f64>,
    size: Option<u32>,
    zh: Option<Highlights>,
    en: Option<Highlights>,
}
fn text(v: &Value) -> Option<String> {
    let s = v.as_str()?.trim();
    (!s.is_empty() && s.chars().count() <= 240 && !s.chars().any(char::is_control))
        .then(|| s.into())
}
fn localized(data: &Value, target: &str, locale: &str) -> Option<Highlights> {
    let items = data["highlights"][locale].as_array()?;
    if !(1..=3).contains(&items.len()) {
        return None;
    }
    Some(Highlights {
        items: items.iter().map(text).collect::<Option<_>>()?,
        notice: text(&data["notices"][target][locale])?,
    })
}
pub(super) fn same_channel(channel: Option<&str>, stable: bool) -> bool {
    matches!(
        (channel, stable),
        (Some("stable"), true) | (Some("candidate"), false)
    )
}
fn package_size(data: &Value, target: &str) -> Option<u32> {
    data["size_bytes"][target]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .filter(|&n| n > 0)
}
pub(super) fn valid(version: &str, url: &str, arch: &str, suffix: &str) -> bool {
    let channel = if version.contains("-rc.") {
        "candidate"
    } else {
        "stable"
    };
    super::history::release(version)
        && url
            == format!(
                "https://cdn.crabnebula.app/download/yexiyue/taletwill/latest/TaleTwill_{version}_{arch}{suffix}?channel={channel}"
            )
}
impl UpdateOffer {
    pub(super) fn new(update: &Update) -> Self {
        let version = update.version.clone();
        let data = &update.raw_json["castglean"];
        let data = if data["schema"] == 1 {
            data
        } else {
            &Value::Null
        };
        let target = &update.target;
        Self {
            release_url: format!("{RELEASES}/tag/v{version}"),
            version,
            notes: update
                .body
                .as_deref()
                .unwrap_or_default()
                .chars()
                .take(2500)
                .collect(),
            published: update.date.map(|date| date.unix_timestamp() as f64),
            size: package_size(data, target),
            zh: localized(data, target, "zh"),
            en: localized(data, target, "en"),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_only_and_strict_url() {
        assert!(same_channel(Some("stable"), true));
        assert!(!same_channel(Some("stable"), false));
        assert!(!same_channel(Some("candidate"), true));
        assert!(!same_channel(None, false));
        let display = serde_json::json!({"size_bytes":{"mac":1024,"win":0}});
        assert_eq!(package_size(&display, "mac"), Some(1024));
        assert_eq!(package_size(&display, "win"), None);
        assert_eq!(package_size(&Value::Null, "mac"), None);
        let data =
            serde_json::json!({"highlights":{"zh":["亮点"]},"notices":{"mac":{"zh":"提醒"}}});
        assert!(localized(&data, "mac", "zh").is_some());
        assert!(localized(&data, "mac", "en").is_none());
        assert!(localized(&data, "win", "zh").is_none());
        assert!(text(&Value::String("x".repeat(241))).is_none());
    }

    #[test]
    fn binds_cloud_downloads_to_app_target_version_and_channel() {
        let url = "https://cdn.crabnebula.app/download/yexiyue/taletwill/latest/TaleTwill_1.0.1_x64-setup.exe?channel=stable";
        assert!(valid("1.0.1", url, "x64", "-setup.exe"));
        for wrong in [
            url.replace("https:", "http:"),
            url.replace("cdn.crabnebula.app", "example.org"),
            url.replace("yexiyue", "other"),
            url.replace("stable", "speedtest"),
            url.replace("stable", "candidate"),
            url.replace("1.0.1", "1.0.2"),
            format!("{url}&channel=candidate"),
            format!("{RELEASES}/download/v1.0.1/TaleTwill_1.0.1_x64-setup.exe"),
        ] {
            assert!(!valid("1.0.1", &wrong, "x64", "-setup.exe"));
        }
        let rc = url
            .replace("1.0.1", "1.0.1-rc.2")
            .replace("stable", "candidate");
        assert!(valid("1.0.1-rc.2", &rc, "x64", "-setup.exe"));
        assert!(!valid("1.0.1-rc.2", &rc, "aarch64", ".app.tar.gz"));
    }
}
