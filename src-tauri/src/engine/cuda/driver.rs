use super::diagnostics::{Diagnostics, Fault};
use anyhow::Context;

pub(super) fn check(facts: &mut Diagnostics, devices: Option<&str>) -> anyhow::Result<()> {
    const QUERY: Fault = Fault::new("driver", "query_failed");
    const INVALID: Fault = Fault::new("driver", "invalid_response");
    const UNSUPPORTED: Fault = Fault::new("driver", "unsupported_capability");
    const TOO_OLD: Fault = Fault::new("driver", "driver_too_old");
    let devices = devices.context(QUERY)?;
    let mut failure = INVALID;
    for line in devices.lines() {
        let Some((driver, capability)) = line.split_once(',') else {
            continue;
        };
        let mut version = driver.trim().split('.');
        let Some(major) = version.next().and_then(|s| s.parse::<u32>().ok()) else {
            continue;
        };
        let compatible = capability.trim() == "12.0";
        if compatible || facts.driver_major.is_none() {
            facts.driver_major = Some(major);
            facts.driver_minor = version.next().and_then(|s| s.parse().ok());
        }
        if compatible {
            if major >= 580 {
                return Ok(());
            }
            failure = TOO_OLD;
        } else if failure == INVALID {
            failure = UNSUPPORTED;
        }
    }
    anyhow::bail!(failure)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn driver_classification_uses_the_compatible_gpu() -> anyhow::Result<()> {
        for (devices, reason) in [
            (None, "query_failed"),
            (Some("bad data"), "invalid_response"),
            (Some("590.1, 8.0"), "unsupported_capability"),
            (Some("579.2, 12.0\n600.0, 8.0"), "driver_too_old"),
        ] {
            let error = check(&mut Diagnostics::default(), devices).unwrap_err();
            assert_eq!(Fault::classify(&error), Fault::new("driver", reason));
        }
        let mut facts = Diagnostics::default();
        check(&mut facts, Some("579.2, 12.0\n580.42, 12.0"))?;
        assert_eq!(
            (facts.driver_major, facts.driver_minor),
            (Some(580), Some(42))
        );
        Ok(())
    }
}
