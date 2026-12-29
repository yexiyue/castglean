use super::diagnostics::{Diagnostics, Fault};
use anyhow::Context;

#[derive(Clone, Debug)]
pub(crate) struct Gpu {
    pub name: String,
    pub vram_mib: u64,
    pub compute_cap: Option<(u32, u32)>,
    pub target: String,
    pub uuid: String,
}

#[cfg(any(windows, target_os = "linux"))]
async fn nvidia_smi() -> Option<String> {
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let system = std::path::PathBuf::from(std::env::var_os("SystemRoot")?);
        let mut cmd = std::process::Command::new(system.join("System32/nvidia-smi.exe"));
        cmd.creation_flags(0x0800_0000);
        cmd
    };
    #[cfg(target_os = "linux")]
    let mut command = std::process::Command::new("/usr/bin/nvidia-smi");
    command
        .arg("--query-gpu=driver_version,compute_cap,uuid,memory.total,name")
        .arg("--format=csv,noheader,nounits");
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        tokio::process::Command::from(command)
            .kill_on_drop(true)
            .output(),
    )
    .await
    .ok()?
    .ok()?;
    output
        .status
        .success()
        .then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

#[cfg(any(windows, target_os = "linux"))]
pub(crate) async fn hardware_gpu() -> Option<Gpu> {
    detect(&mut Diagnostics::default()).await.ok()
}

pub(super) async fn detect(facts: &mut Diagnostics) -> anyhow::Result<Gpu> {
    #[cfg(any(windows, target_os = "linux"))]
    let devices = nvidia_smi().await;
    #[cfg(not(any(windows, target_os = "linux")))]
    let devices: Option<String> = None;
    select(facts, devices.as_deref())
}

/// Select a physical GPU, not a transient ordinal. The worker sees it as CUDA device 0.
pub(super) fn select(facts: &mut Diagnostics, devices: Option<&str>) -> anyhow::Result<Gpu> {
    const INVALID: Fault = Fault::new("driver", "invalid_response");
    const UNSUPPORTED: Fault = Fault::new("driver", "unsupported_capability");
    const TOO_OLD: Fault = Fault::new("driver", "driver_too_old");
    let devices = devices.context(Fault::new("driver", "query_failed"))?;
    let targets: std::collections::BTreeMap<&str, &str> =
        serde_json::from_str(talechime::isolated::CUDA_TARGETS)?;
    let mut failure = INVALID;
    let mut best: Option<Gpu> = None;
    for line in devices.lines() {
        let fields = line.splitn(5, ',').map(str::trim).collect::<Vec<_>>();
        let [driver, capability, uuid, memory, name] = fields.as_slice() else {
            continue;
        };
        let mut version = driver.split('.');
        let Some(major) = version.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let Ok(mib) = memory.parse::<std::num::NonZeroU32>() else {
            continue;
        };
        let mib = u64::from(mib.get());
        if name.is_empty() || !uuid.starts_with("GPU-") {
            continue;
        }
        let Some(target) = targets.get(capability) else {
            if failure == INVALID {
                failure = UNSUPPORTED;
            }
            continue;
        };
        if major < 580 {
            failure = TOO_OLD;
            if best.is_none() {
                facts.driver_major = Some(major);
                facts.driver_minor = version.next().and_then(|s| s.parse().ok());
            }
            continue;
        }
        if best.as_ref().is_some_and(|gpu| gpu.vram_mib >= mib) {
            continue;
        }
        facts.driver_major = Some(major);
        facts.driver_minor = version.next().and_then(|s| s.parse().ok());
        best = Some(Gpu {
            name: name.to_string(),
            vram_mib: mib,
            compute_cap: capability
                .split_once('.')
                .and_then(|(a, b)| Some((a.parse().ok()?, b.parse().ok()?))),
            target: target.to_string(),
            uuid: uuid.to_string(),
        });
    }
    best.context(failure)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn package_matches_sdk_protocol_and_routing() -> anyhow::Result<()> {
        use std::collections::{BTreeMap, BTreeSet};
        let build: serde_json::Value =
            serde_json::from_str(include_str!("../../../../.github/desktop-build.json"))?;
        let gpu = &build["gpu"];
        assert_eq!(gpu["protocol"], talechime::isolated::VERSION);
        let targets: BTreeMap<String, String> =
            serde_json::from_str(talechime::isolated::CUDA_TARGETS)?;
        let packaged: BTreeSet<String> = serde_json::from_value(gpu["arches"].clone())?;
        assert_eq!(targets.into_values().collect::<BTreeSet<_>>(), packaged);
        Ok(())
    }

    #[test]
    fn selects_largest_compatible_device_and_matching_worker() -> anyhow::Result<()> {
        for (devices, reason) in [
            (None, "query_failed"),
            (Some("bad data"), "invalid_response"),
            (
                Some("590.1, 7.5, GPU-a, 8192, Old"),
                "unsupported_capability",
            ),
            (Some("579.2, 8.9, GPU-b, 8192, New"), "driver_too_old"),
        ] {
            let err = select(&mut Diagnostics::default(), devices).unwrap_err();
            assert_eq!(Fault::classify(&err), Fault::new("driver", reason));
        }
        for invalid in ["NaN", "inf", "-1", "0", "18446744073709551615"] {
            let data = format!("590.1, 8.6, GPU-a, {invalid}, Invalid");
            assert!(select(&mut Diagnostics::default(), Some(&data)).is_err());
        }
        for (cap, target) in [("8.6", "86"), ("8.9", "86"), ("12.0", "120")] {
            let data = format!(
                "590.1, 7.5, GPU-a, 32000, Old\n590.1, 8.6, GPU-b, 4096, Small\n590.1, {cap}, GPU-c, 8192, Large"
            );
            let gpu = select(&mut Diagnostics::default(), Some(&data))?;
            assert_eq!(gpu.target, target);
            assert_eq!(gpu.uuid, "GPU-c");
            assert_eq!(gpu.name, "Large");
            assert_eq!(gpu.vram_mib, 8192);
            assert!(gpu.compute_cap.is_some());
        }
        Ok(())
    }
}
