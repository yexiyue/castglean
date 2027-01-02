//! Query graphics adapters without installing HIP. Older Windows builds may lack DXCore.
use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
use windows::{
    Win32::Graphics::DXCore::{
        DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS, DXCoreHardwareID, HardwareID, IDXCoreAdapter,
        IDXCoreAdapterFactory, IDXCoreAdapterList, IsIntegrated,
    },
    core::{GUID, HRESULT, Interface},
};

/// None means the device or its integration status could not be identified.
pub(super) fn discrete_amd() -> Option<bool> {
    type Create = unsafe extern "system" fn(*const GUID, *mut *mut std::ffi::c_void) -> HRESULT;
    // SAFETY: the system DLL outlives all interfaces, IID matches the factory,
    // and property buffers use the DXCore hardware ID and one-byte bool layouts.
    unsafe {
        let dll = Library::load_with_flags("dxcore.dll", LOAD_LIBRARY_SEARCH_SYSTEM32).ok()?;
        let create = dll.get::<Create>(b"DXCoreCreateAdapterFactory\0").ok()?;
        let mut ptr = std::ptr::null_mut();
        create(&IDXCoreAdapterFactory::IID, &mut ptr).ok().ok()?;
        if ptr.is_null() {
            return None;
        }
        let factory = IDXCoreAdapterFactory::from_raw(ptr);
        let list: IDXCoreAdapterList = factory
            .CreateAdapterList(&[DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS])
            .ok()?;
        let mut result = Some(false);
        for i in 0..list.GetAdapterCount() {
            let adapter: IDXCoreAdapter = list.GetAdapter(i).ok()?;
            let mut id = DXCoreHardwareID::default();
            adapter
                .GetProperty(
                    HardwareID,
                    size_of_val(&id),
                    std::ptr::addr_of_mut!(id).cast(),
                )
                .ok()?;
            if id.vendorID != 0x1002 {
                continue;
            }
            let mut integrated = 0u8;
            if adapter
                .GetProperty(IsIntegrated, 1, std::ptr::addr_of_mut!(integrated).cast())
                .is_err()
            {
                result = None;
            } else if integrated == 0 {
                return Some(true);
            }
        }
        result
    }
}
