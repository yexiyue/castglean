//! Hardware reporting is limited to manufacturer labels and capacity bands.
use crate::{engine::InferenceDevice, tts_routing::hardware};
use serde_json::{Value, json};

pub(crate) fn memory_band(bytes: Option<u64>) -> &'static str {
    match bytes {
        None | Some(0) => "unknown",
        Some(value) => match value >> 30 {
            0..=7 => "under_8",
            8..=15 => "8_15",
            16..=31 => "16_31",
            32..=63 => "32_63",
            _ => "64_plus",
        },
    }
}

// Accept product labels only from specific OS APIs, never host names or serial numbers.
fn model_label(value: Option<&str>) -> Option<String> {
    let label = value?.trim();
    if label.is_empty()
        || label.len() > 128
        || label
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | '@' | ':'))
        || uuid::Uuid::parse_str(label).is_ok()
        || matches!(
            label.to_ascii_lowercase().as_str(),
            "unknown" | "default string" | "system product name" | "to be filled by o.e.m."
        )
    {
        return None;
    }
    Some(label.split_whitespace().collect::<Vec<_>>().join(" "))
}

fn cpu_label(value: Option<&str>) -> Option<String> {
    // Intel brand strings may end in " @ 2.40GHz". Drop the frequency, never an arbitrary suffix.
    let label = value?;
    let cpu = match label.rsplit_once(" @ ") {
        Some((model, freq))
            if freq
                .strip_suffix("GHz")
                .is_some_and(|v| v.parse::<f32>().is_ok()) =>
        {
            model
        }
        _ => label,
    };
    model_label(Some(cpu))
}

#[cfg(target_os = "macos")]
fn system_labels() -> (Option<String>, Option<String>) {
    (
        hardware::mac_system_value(c"hw.model"),
        hardware::mac_system_value(c"kern.osproductversion"),
    )
}

#[cfg(not(target_os = "macos"))]
fn system_labels() -> (Option<String>, Option<String>) {
    // A named registry value avoids positional SMBIOS decoding of adjacent identifiers.
    #[cfg(windows)]
    let model = windows_registry::LOCAL_MACHINE
        .open(r"HARDWARE\DESCRIPTION\System\BIOS")
        .and_then(|key| key.get_string("SystemProductName"))
        .ok();
    #[cfg(not(windows))]
    let model = sysinfo::Product::name();
    (model, sysinfo::System::os_version())
}

pub(super) async fn properties() -> Value {
    let (profile, labels) = tokio::join!(
        hardware::detect_profile(),
        tokio::task::spawn_blocking(system_labels)
    );
    let (model, release) = labels.unwrap_or_default();
    // On Apple Silicon this is the shared SoC. CPU fallback cannot identify a GPU.
    let gpu = match profile.accelerator {
        InferenceDevice::Cpu => None,
        _ => model_label(profile.chip_name.as_deref()),
    };
    json!({
        "hardware_model": model_label(model.as_deref()),
        "cpu_model": cpu_label(profile.cpu_model.as_deref()),
        "gpu_model": gpu,
        "os_version": model_label(release.as_deref()),
        "accelerator": profile.accelerator.as_str(),
        "compute_tier": profile.tier,
        "ram_gib_band": memory_band(profile.total_ram_bytes),
        "vram_gib_band": memory_band(profile.gpu_vram_bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_bands_exclude_unknown_capacity() {
        assert_eq!(memory_band(None), "unknown");
        assert_eq!(memory_band(Some(0)), "unknown");
        for (gib, expected) in [
            (4, "under_8"),
            (8, "8_15"),
            (16, "16_31"),
            (32, "32_63"),
            (64, "64_plus"),
        ] {
            assert_eq!(memory_band(Some(gib << 30)), expected);
        }
    }

    #[test]
    fn only_product_labels_are_accepted() {
        for invalid in [
            "",
            "user@example.org",
            "C:\\Users",
            "/home/name",
            "one\ntwo",
            "12345678-1234-1234-1234-123456789012",
            "System Product Name",
        ] {
            assert_eq!(model_label(Some(invalid)), None);
        }
        for expected in [
            "Mac16,1",
            "Apple M4 Pro",
            "NVIDIA GeForce RTX 5070",
            "11 (26100)",
            "26.1",
        ] {
            assert_eq!(model_label(Some(expected)).as_deref(), Some(expected));
        }
        assert_eq!(
            model_label(Some("  AMD   Ryzen  ")).as_deref(),
            Some("AMD Ryzen")
        );
    }

    #[test]
    fn intel_clock_is_not_an_email() {
        assert_eq!(
            cpu_label(Some("Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz")).as_deref(),
            Some("Intel(R) Core(TM) i9-9980HK CPU")
        );
        assert!(cpu_label(Some("user @ example.org")).is_none());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test]
    async fn mac_device_has_only_the_approved_fields() {
        let props = properties().await;
        assert_eq!(props.as_object().unwrap().len(), 8);
        for key in [
            "hardware_model",
            "cpu_model",
            "accelerator",
            "compute_tier",
            "ram_gib_band",
            "vram_gib_band",
        ] {
            assert!(props[key].is_string(), "missing {key}");
        }
        assert!(props.get("gpu_model").is_some());
        assert!(
            props["os_version"].as_str().is_some_and(
                |s| s.contains('.') && s.chars().all(|c| c.is_ascii_digit() || c == '.')
            )
        );
    }
}
