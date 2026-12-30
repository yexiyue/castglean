//! WASAPI endpoint metadata and shared-mode loopback. Only render endpoints
//! can be opened for loopback. COM interfaces stay on their owning worker.
use super::{Acquire, Arc, Control, INTERRUPTED, PERMISSION, Pipe, UNAVAILABLE, UNSUPPORTED};
use windows::{
    Win32::{
        Devices::FunctionDiscovery::PKEY_Device_FriendlyName,
        Foundation::E_ACCESSDENIED,
        Media::Audio::*,
        System::Com::{
            StructuredStorage::{PropVariantClear, PropVariantToStringAlloc},
            *,
        },
    },
    core::{Error, PWSTR},
};

fn error(e: Error) -> String {
    match e.code() {
        E_ACCESSDENIED => PERMISSION,
        AUDCLNT_E_UNSUPPORTED_FORMAT => UNSUPPORTED,
        _ => UNAVAILABLE,
    }
    .into()
}
struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        // SAFETY: balanced with a successful CoInitializeEx on this worker.
        unsafe { CoUninitialize() }
    }
}

fn devices() -> Result<(Apartment, IMMDeviceEnumerator), String> {
    // SAFETY: apartment is created before any COM object and dropped last.
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED)
            .ok()
            .map_err(error)?;
        let apartment = Apartment;
        let devices = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(error)?;
        Ok((apartment, devices))
    }
}

unsafe fn take_string(value: PWSTR) -> Result<String, String> {
    if value.is_null() {
        return Err(UNAVAILABLE.into());
    }
    // SAFETY: both GetId and PropVariantToStringAlloc return owned, nul-terminated COM strings.
    unsafe {
        let text = value.to_string();
        CoTaskMemFree(Some(value.0.cast()));
        text.map_err(|_| UNAVAILABLE.into())
    }
}

fn label(device: &IMMDevice) -> Result<String, String> {
    // SAFETY: read-only property store, PROPVARIANT cleared even on conversion failure.
    unsafe {
        let store = device.OpenPropertyStore(STGM_READ).map_err(error)?;
        let mut name = store.GetValue(&PKEY_Device_FriendlyName).map_err(error)?;
        let value = PropVariantToStringAlloc(&name);
        let _ = PropVariantClear(&mut name);
        take_string(value.map_err(error)?)
    }
}

pub(super) fn sources() -> Result<super::Sources, String> {
    endpoints(eRender, eMultimedia)
}

pub(super) fn inputs() -> super::Sources {
    // CPAL resolves the eConsole default for input.
    endpoints(eCapture, eConsole).unwrap_or_default()
}

fn endpoints(flow: EDataFlow, role: ERole) -> Result<super::Sources, String> {
    let (_apartment, enumerator) = devices()?;
    let mut list = Vec::new();
    // SAFETY: interfaces are scoped to the initialized apartment.
    unsafe {
        let preferred = enumerator
            .GetDefaultAudioEndpoint(flow, role)
            .ok()
            .and_then(|d| take_string(d.GetId().ok()?).ok());
        let devices = enumerator
            .EnumAudioEndpoints(flow, DEVICE_STATE_ACTIVE)
            .map_err(error)?;
        for index in 0..devices.GetCount().map_err(error)? {
            let Ok(device) = devices.Item(index) else {
                continue;
            };
            let Ok(id) = device.GetId() else { continue };
            if let (Ok(id), Ok(name)) = (take_string(id), label(&device)) {
                list.push((id, name));
            }
        }
        if flow == eCapture {
            let default = list
                .iter()
                .find(|(id, _)| Some(id) == preferred.as_ref())
                .map(|(_, name)| name.clone());
            for (id, _) in &mut list {
                id.insert_str(0, "device:");
            }
            if let Some(name) = default {
                list.insert(0, ("default".into(), name));
            }
        } else {
            list.sort_by_key(|(id, _)| Some(id) != preferred.as_ref());
        }
    }
    Ok(list)
}

pub(super) struct Loopback {
    capture: IAudioCaptureClient,
    client: IAudioClient,
    pipe: Arc<Pipe>,
    received: bool,
    _apartment: Apartment,
}

pub(super) fn open(source: &str, pipe: Arc<Pipe>, state: &Control) -> Result<Loopback, String> {
    let (apartment, enumerator) = devices()?;
    // SAFETY: re-resolve the opaque ID only within active render endpoints.
    // Shared engine converts the endpoint mix to packed stereo float.
    unsafe {
        let devices = enumerator
            .EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)
            .map_err(error)?;
        let device = (0..devices.GetCount().map_err(error)?)
            .find_map(|i| {
                let d = devices.Item(i).ok()?;
                (take_string(d.GetId().ok()?).ok()? == source).then_some(d)
            })
            .ok_or(UNAVAILABLE)?;
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(error)?;
        let format = WAVEFORMATEX {
            wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
            nChannels: 2,
            nSamplesPerSec: 48000,
            nAvgBytesPerSec: 48000 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        client
            .Initialize(
                AUDCLNT_SHAREMODE_SHARED,
                AUDCLNT_STREAMFLAGS_LOOPBACK
                    | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM
                    | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                1_000_000,
                0,
                &format,
                None,
            )
            .map_err(error)?;
        let capture = client.GetService().map_err(error)?;
        if state.stop.load(Acquire) {
            return Err(INTERRUPTED.into());
        }
        client.Start().map_err(error)?;
        Ok(Loopback {
            capture,
            client,
            pipe,
            received: false,
            _apartment: apartment,
        })
    }
}

impl super::Device for Loopback {
    fn pump(&mut self) -> Result<(), ()> {
        // SAFETY: every successful nonempty GetBuffer is paired with ReleaseBuffer.
        // The OS may supply a null pointer for silent packets.
        unsafe {
            for _ in 0..16 {
                if self.capture.GetNextPacketSize().map_err(|_| ())? == 0 {
                    break;
                }
                let (mut ptr, mut frames, mut flags) = (std::ptr::null_mut(), 0, 0);
                self.capture
                    .GetBuffer(&mut ptr, &mut frames, &mut flags, None, None)
                    .map_err(|_| ())?;
                if frames == 0 {
                    break;
                }
                let size = frames as usize * 8;
                let gap = flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY.0 as u32 != 0;
                // WASAPI may flag the first packet as a discontinuity.
                if gap && self.received {
                    self.pipe.fail();
                } else if flags & AUDCLNT_BUFFERFLAGS_SILENT.0 as u32 != 0 {
                    self.pipe.silence(size);
                } else if ptr.is_null() {
                    self.pipe.fail();
                } else {
                    self.pipe
                        .push(std::slice::from_raw_parts(ptr, size), 48000, 2);
                }
                self.received = true;
                self.capture.ReleaseBuffer(frames).map_err(|_| ())?;
                if self.pipe.failed.load(Acquire) {
                    return Err(());
                }
            }
        }
        Ok(())
    }
}

impl Drop for Loopback {
    fn drop(&mut self) {
        // SAFETY: stop before releasing capture, client and finally COM.
        unsafe {
            let _ = self.client.Stop();
        }
    }
}
