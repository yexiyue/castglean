// Compiled into the executable only. A faulty driver must not take down the UI.
#[cfg(any(feature = "vulkan", target_os = "macos"))]
pub fn check(backend: &str) -> candle_core::Result<bool> {
    use candle_core::{Device, Tensor};
    let device = match backend {
        #[cfg(target_os = "macos")]
        "metal" => Device::new_metal(0)?,
        #[cfg(feature = "vulkan")]
        "vulkan" => {
            let device = Device::new_vulkan(0)?;
            match device.as_vulkan_device()?.device_type() {
                "discrete" => (),
                "integrated" if cfg!(target_os = "macos") => (),
                _ => return Ok(false),
            }
            device
        }
        _ => return Ok(false),
    };
    // Large enough to exercise the native matmul path. Integer inputs keep
    // the expected output exact even when the GPU uses reduced precision.
    const N: usize = 256;
    let data: Vec<f32> = (0..N * N).map(|i| (i % N % 4) as f32).collect();
    let a = Tensor::from_vec(data, (N, N), &device)?;
    #[cfg(feature = "vulkan")]
    let before = if backend == "vulkan" {
        let gpu = device.as_vulkan_device()?;
        if !gpu.native_kernels_enabled() {
            return Ok(false);
        }
        // Discrete devices normally wait for quantized weights before enabling
        // plain F32 shaders. This override is confined to the probe process.
        candle_core::vulkan_backend::shaders::set_native_override(Some(true));
        Some(gpu.diagnostics())
    } else {
        None
    };
    let product = a.matmul(&a)?;
    let values = product.to_vec2::<f32>()?;
    #[cfg(feature = "vulkan")]
    if let Some(before) = before {
        let stats = device.as_vulkan_device()?.diagnostics();
        if stats.native_dispatches <= before.native_dispatches
            || stats.host_fallbacks != before.host_fallbacks
            || stats.failed
            || stats.device_lost
        {
            return Ok(false);
        }
    }
    Ok(values
        .iter()
        .flatten()
        .enumerate()
        .all(|(i, v)| *v == (i % 4 * (N / 4) * 6) as f32))
}
