//! Device compute tiering and hardware profiling for TTS model recommendations.
//!
//! Autoregressive and diffusion TTS backends (Qwen3 1.7B, VoxCPM 2B) are
//! memory-bandwidth bound. Knowing only whether Metal or CUDA exists is not
//! enough to predict real-time playback: an Apple M1 base chip (68 GB/s) or
//! RTX 3050 (6 GB) behaves very differently from an M4 Pro (273 GB/s) or
//! RTX 5070 (12 GB).
use crate::engine::InferenceDevice;
use serde::Serialize;

/// Coarse compute/bandwidth tier used to pick the highest-quality model that
/// still synthesizes smoothly on this machine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ComputeTier {
    /// Low available memory (< 3 GiB), unknown memory budget, or < 6 GB VRAM.
    Compact,
    /// Apple Silicon base chips (M1-M4), Intel Mac, CPU-only Windows/Linux, or
    /// entry-level GPUs (6 GB VRAM / older architectures).
    Standard,
    /// Apple Silicon M1-M3 Pro (150-200 GB/s), or mid-range NVIDIA RTX GPUs
    /// (e.g. RTX 3060 / 4060 / 5060 with >= 8 GB VRAM).
    High,
    /// Apple Silicon M4+ Pro / any Max / any Ultra (>= 273 GB/s), or high-end
    /// NVIDIA RTX GPUs (e.g. RTX 3080 12GB / 3090 / 4070+ / 5060 Ti 16GB / 5070+).
    Ultra,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DeviceProfile {
    pub chip_name: Option<String>,
    // CUDA replaces chip_name with the GPU. Keep the CPU label host-only.
    #[serde(skip)]
    pub cpu_model: Option<String>,
    pub accelerator: InferenceDevice,
    pub tier: ComputeTier,
    pub total_ram_gb: Option<f64>,
    pub available_ram_gb: Option<f64>,
    pub gpu_vram_gb: Option<f64>,
    #[serde(skip)]
    pub total_ram_bytes: Option<u64>,
    #[serde(skip)]
    pub available_ram_bytes: Option<u64>,
    #[serde(skip)]
    pub gpu_vram_bytes: Option<u64>,
}

impl DeviceProfile {
    /// Effective memory budget for TTS model routing and recommendations.
    pub(crate) fn routing_ram_bytes(&self) -> Option<u64> {
        device_memory_budget(self.total_ram_bytes, self.available_ram_bytes)
    }
}

/// Minimum compute tier required for an expressive model to earn automatic
/// priority over compact models on an accelerated backend.
pub(crate) fn expressive_min_tier(backend: &str, model: &str) -> ComputeTier {
    match (backend, model) {
        ("qwen", "1.7b-customvoice" | "1.7b-base") | ("voxcpm", "2b-bf16") => ComputeTier::Ultra,
        ("voxcpm", "2b-q8_0")
        | ("qwen", "0.6b-customvoice" | "0.6b-base")
        | ("indextts", _)
        | ("cosyvoice3", _)
        | ("omnivoice", _) => ComputeTier::High,
        ("moss", "realtime-1.7b") => ComputeTier::Ultra,
        ("moss", "nano-candle") => ComputeTier::Standard,
        ("kokoro", _) => ComputeTier::Compact,
        _ => ComputeTier::Standard,
    }
}

/// Parse Apple Silicon brand strings such as `"Apple M4 Pro"`, `"Apple M3 Max"`,
/// `"Apple M1"`, `"Apple M2 Ultra"`. Returns `None` for non-Apple CPUs.
#[cfg(any(target_os = "macos", test))]
pub(crate) fn parse_apple_silicon_tier(brand: &str) -> Option<ComputeTier> {
    let lower = brand.to_ascii_lowercase();
    let rest = lower.split("apple m").nth(1)?;
    let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
    let generation = digits.parse::<u32>().ok()?;
    let suffix = &rest[digits.len()..];
    let has_word = |word: &str| {
        suffix
            .split(|ch: char| !ch.is_ascii_alphanumeric())
            .any(|token| token == word)
    };
    if has_word("ultra") || has_word("max") {
        Some(ComputeTier::Ultra)
    } else if has_word("pro") {
        if generation >= 4 {
            Some(ComputeTier::Ultra)
        } else {
            Some(ComputeTier::High)
        }
    } else {
        Some(ComputeTier::Standard)
    }
}

/// Parse NVIDIA GPU name, total VRAM (in MiB), and optional CUDA compute
/// capability `(major, minor)` into a `ComputeTier`.
#[cfg(any(windows, target_os = "linux", test))]
pub(crate) fn parse_nvidia_gpu_tier(
    name: &str,
    vram_mib: u64,
    compute_cap: Option<(u32, u32)>,
) -> ComputeTier {
    if vram_mib < 6_000 {
        return ComputeTier::Compact;
    }
    if vram_mib < 8_000 {
        return ComputeTier::Standard;
    }

    let lower = name.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|ch: char| !ch.is_ascii_alphanumeric())
        .filter(|token| !token.is_empty())
        .collect();

    let is_datacenter_or_pro = tokens.iter().any(|token| {
        matches!(
            *token,
            "a100" | "h100" | "h200" | "b100" | "b200" | "l40" | "l40s" | "a6000" | "a5000"
        )
    }) || (tokens.contains(&"rtx")
        && (tokens.contains(&"ada") || tokens.contains(&"blackwell"))
        && tokens
            .iter()
            .any(|t| matches!(*t, "4000" | "4500" | "5000" | "6000")));

    if is_datacenter_or_pro && vram_mib >= 12_000 {
        return ComputeTier::Ultra;
    }

    if let Some((series, model_class, is_ti_or_super)) = parse_geforce_model(&tokens) {
        if vram_mib >= 12_000 {
            if series >= 40 && model_class >= 70 {
                return ComputeTier::Ultra;
            }
            if series >= 50 && model_class >= 60 && is_ti_or_super {
                return ComputeTier::Ultra;
            }
            if series == 30 && model_class >= 80 {
                return ComputeTier::Ultra;
            }
        }
        if series >= 30 && model_class >= 60 {
            return ComputeTier::High;
        }
        if series == 20 && model_class >= 80 {
            return ComputeTier::High;
        }
        return ComputeTier::Standard;
    }

    match compute_cap {
        Some((major, _)) if major >= 10 && vram_mib >= 12_000 => ComputeTier::Ultra,
        Some((major, _)) if major >= 8 && vram_mib >= 8_000 => ComputeTier::High,
        _ => ComputeTier::Standard,
    }
}

#[cfg(any(windows, target_os = "linux", test))]
fn parse_geforce_model(tokens: &[&str]) -> Option<(u32, u32, bool)> {
    let is_ti_or_super = tokens.iter().any(|t| *t == "ti" || *t == "super");
    for token in tokens {
        if token.len() == 4
            && token.bytes().all(|b| b.is_ascii_digit())
            && let Ok(number) = token.parse::<u32>()
        {
            let series = number / 100;
            let class = number % 100;
            if matches!(series, 16 | 20 | 30 | 40 | 50 | 60 | 70)
                && matches!(class, 50 | 60 | 70 | 80 | 90)
            {
                return Some((series, class, is_ti_or_super));
            }
        }
    }
    None
}

fn round_gb(bytes: u64) -> f64 {
    let gb = (bytes as f64) / (1024.0 * 1024.0 * 1024.0);
    (gb * 10.0).round() / 10.0
}

/// Derive a model-routing memory budget (~2/3 of total device RAM) from total
/// installed memory rather than instantaneous free memory, falling back to
/// available memory only if total RAM cannot be queried.
pub(crate) fn device_memory_budget(
    total_ram: Option<u64>,
    available_ram: Option<u64>,
) -> Option<u64> {
    total_ram
        .filter(|&bytes| bytes > 0)
        .map(|total| (total / 3) * 2)
        .or(available_ram)
}

fn cpu_tier_from_ram(total_ram: Option<u64>, available_ram: Option<u64>) -> ComputeTier {
    match total_ram {
        Some(total) if total >= (8_u64 << 30) => ComputeTier::Standard,
        Some(_) => ComputeTier::Compact,
        None => match available_ram {
            Some(bytes) if bytes >= (3_u64 << 30) => ComputeTier::Standard,
            _ => ComputeTier::Compact,
        },
    }
}

/// Blocking helper returning the memory budget used by TTS routing/ordering.
pub(crate) fn routing_ram_budget_sync() -> Option<u64> {
    let (total, _) = read_host_ram_and_brand();
    device_memory_budget(total, None).or_else(crate::chapter_audio::available_synthesis_memory)
}

/// Detect the current host hardware profile asynchronously.
pub(crate) async fn detect_profile() -> DeviceProfile {
    let (available_ram_bytes, total_ram_bytes, cpu_brand) = tokio::task::spawn_blocking(|| {
        let available = crate::chapter_audio::available_synthesis_memory();
        let (total, brand) = read_host_ram_and_brand();
        (available, total, brand)
    })
    .await
    .unwrap_or((None, None, None));

    let profile = DeviceProfile {
        cpu_model: cpu_brand.clone(),
        chip_name: cpu_brand,
        accelerator: InferenceDevice::Cpu,
        tier: cpu_tier_from_ram(total_ram_bytes, available_ram_bytes),
        total_ram_gb: total_ram_bytes.map(round_gb),
        available_ram_gb: available_ram_bytes.map(round_gb),
        gpu_vram_gb: None,
        total_ram_bytes,
        available_ram_bytes,
        gpu_vram_bytes: None,
    };

    #[cfg(target_os = "macos")]
    if let Some(tier) = profile
        .chip_name
        .as_deref()
        .and_then(parse_apple_silicon_tier)
    {
        return DeviceProfile {
            accelerator: InferenceDevice::Metal,
            tier: clamp_tier_by_ram(tier, total_ram_bytes, available_ram_bytes),
            ..profile
        };
    }

    #[cfg(any(windows, target_os = "linux"))]
    if let Some(gpu) = probe_nvidia_gpu().await {
        let vram_bytes = gpu.vram_mib << 20;
        return DeviceProfile {
            tier: parse_nvidia_gpu_tier(&gpu.name, gpu.vram_mib, gpu.compute_cap),
            chip_name: Some(gpu.name),
            accelerator: InferenceDevice::Cuda,
            gpu_vram_gb: Some(round_gb(vram_bytes)),
            gpu_vram_bytes: Some(vram_bytes),
            ..profile
        };
    }
    profile
}

#[cfg(any(target_os = "macos", test))]
fn clamp_tier_by_ram(
    base_tier: ComputeTier,
    total_ram: Option<u64>,
    available_ram: Option<u64>,
) -> ComputeTier {
    match total_ram {
        Some(total) if total < (8_u64 << 30) => ComputeTier::Compact,
        Some(total) if total < (16_u64 << 30) => base_tier.min(ComputeTier::Standard),
        Some(total) if total < (24_u64 << 30) => base_tier.min(ComputeTier::High),
        Some(_) => base_tier,
        None => match available_ram {
            None => ComputeTier::Compact,
            Some(bytes) if bytes < (3_u64 << 30) => ComputeTier::Compact,
            Some(bytes) if bytes < (6_u64 << 30) => base_tier.min(ComputeTier::Standard),
            Some(bytes) if bytes < (10_u64 << 30) => base_tier.min(ComputeTier::High),
            Some(_) => base_tier,
        },
    }
}

#[cfg(target_os = "macos")]
fn read_host_ram_and_brand() -> (Option<u64>, Option<String>) {
    let mut total: u64 = 0;
    let mut total_size = size_of::<u64>();
    // SAFETY: C string literal is NUL-terminated and total/total_size are valid writable pointers.
    let total_rc = unsafe {
        libc::sysctlbyname(
            c"hw.memsize".as_ptr(),
            (&raw mut total).cast(),
            &raw mut total_size,
            std::ptr::null_mut(),
            0,
        )
    };
    let total_ram = (total_rc == 0 && total_size == size_of::<u64>() && total > 0).then_some(total);

    (total_ram, mac_system_value(c"machdep.cpu.brand_string"))
}

#[cfg(target_os = "macos")]
pub(crate) fn mac_system_value(key: &std::ffi::CStr) -> Option<String> {
    let mut buf = [0_u8; 256];
    let mut size = buf.len();
    // SAFETY: key is NUL-terminated and buf/size are valid writable pointers.
    let rc = unsafe {
        libc::sysctlbyname(
            key.as_ptr(),
            buf.as_mut_ptr().cast(),
            &raw mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if rc == 0 && size > 0 {
        let len = buf[..size.min(buf.len())]
            .iter()
            .position(|&b| b == 0)
            .unwrap_or(size.min(buf.len()));
        std::str::from_utf8(&buf[..len])
            .ok()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
    } else {
        None
    }
}

#[cfg(not(target_os = "macos"))]
fn read_host_ram_and_brand() -> (Option<u64>, Option<String>) {
    let system = sysinfo::System::new_with_specifics(
        sysinfo::RefreshKind::nothing()
            .with_memory(sysinfo::MemoryRefreshKind::nothing().with_ram())
            .with_cpu(sysinfo::CpuRefreshKind::nothing()),
    );
    let total = system.total_memory();
    let total = (total > 0).then_some(total);
    let brand = system
        .cpus()
        .first()
        .map(|cpu| cpu.brand().trim().to_owned())
        .filter(|brand| !brand.is_empty());
    (total, brand)
}

#[cfg(any(windows, target_os = "linux", test))]
struct NvidiaGpuInfo {
    name: String,
    vram_mib: u64,
    compute_cap: Option<(u32, u32)>,
}

#[cfg(any(windows, target_os = "linux"))]
pub(crate) async fn nvidia_smi(fields: &str) -> Option<String> {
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
        .arg(format!("--query-gpu={fields}"))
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
async fn probe_nvidia_gpu() -> Option<NvidiaGpuInfo> {
    let text = nvidia_smi("name,memory.total,compute_cap").await?;
    text.lines()
        .filter_map(parse_nvidia_smi_line)
        .max_by_key(|gpu| {
            (
                parse_nvidia_gpu_tier(&gpu.name, gpu.vram_mib, gpu.compute_cap),
                gpu.vram_mib,
            )
        })
}

#[cfg(any(windows, target_os = "linux", test))]
fn parse_nvidia_smi_line(line: &str) -> Option<NvidiaGpuInfo> {
    let mut parts = line.split(',').map(str::trim);
    let name = parts.next()?.to_owned();
    if name.is_empty() {
        return None;
    }
    let vram_mib = parts.next()?.parse::<u32>().ok()?;
    if vram_mib == 0 {
        return None;
    }
    let compute_cap = parts.next().and_then(|cap| {
        let (major, minor) = cap.split_once('.')?;
        Some((major.parse().ok()?, minor.parse().ok()?))
    });
    Some(NvidiaGpuInfo {
        name,
        vram_mib: u64::from(vram_mib),
        compute_cap,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apple_silicon_brand_maps_to_expected_compute_tiers() {
        assert_eq!(
            parse_apple_silicon_tier("Apple M1"),
            Some(ComputeTier::Standard)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M2"),
            Some(ComputeTier::Standard)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M3"),
            Some(ComputeTier::Standard)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M4"),
            Some(ComputeTier::Standard)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M1 Pro"),
            Some(ComputeTier::High)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M2 Pro"),
            Some(ComputeTier::High)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M3 Pro"),
            Some(ComputeTier::High)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M4 Pro"),
            Some(ComputeTier::Ultra)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M5 Pro"),
            Some(ComputeTier::Ultra)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M1 Max"),
            Some(ComputeTier::Ultra)
        );
        assert_eq!(
            parse_apple_silicon_tier("Apple M3 Ultra"),
            Some(ComputeTier::Ultra)
        );
        assert_eq!(
            parse_apple_silicon_tier("Intel(R) Core(TM) i9-9980HK CPU @ 2.40GHz"),
            None
        );
    }

    #[test]
    fn nvidia_gpu_tiers_distinguish_3060_4060_5060_5060ti_and_flagships() {
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce GTX 1650", 4096, Some((7, 5))),
            ComputeTier::Compact
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 3050 Laptop GPU", 6144, Some((8, 6))),
            ComputeTier::Standard
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 4050 Laptop GPU", 6144, Some((8, 9))),
            ComputeTier::Standard
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 3060", 12288, Some((8, 6))),
            ComputeTier::High
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 4060", 8192, Some((8, 9))),
            ComputeTier::High
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 5060", 8192, Some((12, 0))),
            ComputeTier::High
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 5060 Ti", 16384, Some((12, 0))),
            ComputeTier::Ultra
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 4070", 12288, Some((8, 9))),
            ComputeTier::Ultra
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 5070", 12288, Some((12, 0))),
            ComputeTier::Ultra
        );
        assert_eq!(
            parse_nvidia_gpu_tier("NVIDIA GeForce RTX 3090", 24576, Some((8, 6))),
            ComputeTier::Ultra
        );
    }

    #[test]
    fn tier_uses_total_device_memory_not_transient_available_ram() {
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::Ultra, Some(24 << 30), None),
            ComputeTier::Ultra
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::Ultra, Some(24 << 30), Some(9 << 30)),
            ComputeTier::Ultra
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::Ultra, Some(16 << 30), Some(12 << 30)),
            ComputeTier::High
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::High, Some(18 << 30), None),
            ComputeTier::High
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::High, Some(8 << 30), Some(5 << 30)),
            ComputeTier::Standard
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::Ultra, Some(4 << 30), Some(3 << 30)),
            ComputeTier::Compact
        );
        assert_eq!(
            clamp_tier_by_ram(ComputeTier::Ultra, None, Some(2 << 30)),
            ComputeTier::Compact
        );
        assert_eq!(
            cpu_tier_from_ram(Some(16 << 30), None),
            ComputeTier::Standard
        );
        assert_eq!(
            cpu_tier_from_ram(Some(4 << 30), Some(3 << 30)),
            ComputeTier::Compact
        );
    }

    #[test]
    fn device_memory_budget_scales_with_total_device_memory() {
        assert_eq!(device_memory_budget(Some(24 << 30), None), Some(16 << 30));
        assert_eq!(
            device_memory_budget(Some(16 << 30), Some(6 << 30)),
            Some(((16_u64 << 30) / 3) * 2)
        );
        assert_eq!(
            device_memory_budget(Some(8 << 30), None),
            Some(((8_u64 << 30) / 3) * 2)
        );
        assert_eq!(device_memory_budget(None, Some(7 << 30)), Some(7 << 30));
    }

    #[test]
    fn nvidia_smi_csv_line_parses_cleanly() {
        for invalid in ["NaN", "inf", "-1", "0", "18446744073709551615"] {
            assert!(parse_nvidia_smi_line(&format!("GPU, {invalid}, 8.0")).is_none());
        }
        let parsed = parse_nvidia_smi_line("NVIDIA GeForce RTX 5060 Ti, 16384, 12.0").unwrap();
        assert_eq!(parsed.name, "NVIDIA GeForce RTX 5060 Ti");
        assert_eq!(parsed.vram_mib, 16384);
        assert_eq!(parsed.compute_cap, Some((12, 0)));
    }
}
