/// A failed read must not reuse a previous estimate when deciding to retain a model.
#[cfg(not(target_os = "macos"))]
pub(super) fn available_bytes() -> Option<u64> {
    let system = sysinfo::System::new_with_specifics(
        sysinfo::RefreshKind::nothing()
            .with_memory(sysinfo::MemoryRefreshKind::nothing().with_ram()),
    );
    let bytes = system.available_memory();
    (bytes > 0).then_some(bytes)
}

#[cfg(target_os = "macos")]
pub(super) fn available_bytes() -> Option<u64> {
    let mut level: libc::c_int = 0;
    let mut size = size_of::<libc::c_int>();
    // SAFETY: The name is terminated, and level and size are writable for this read.
    let result = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            (&raw mut level).cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    // The sysctl reports dispatch flags. Normal is 1.
    if result != 0 || size != size_of::<libc::c_int>() || level != 1 {
        return None;
    }

    unsafe extern "C" {
        fn mach_port_deallocate(
            task: libc::mach_port_t,
            name: libc::mach_port_t,
        ) -> libc::kern_return_t;
    }
    let mut count = libc::HOST_VM_INFO64_COUNT;
    // SAFETY: The statistics struct contains only integers and is valid zeroed.
    let mut stats: libc::vm_statistics64 = unsafe { std::mem::zeroed() };
    #[allow(
        deprecated,
        reason = "The Mach API reports reclaimable pages for macOS memory estimates."
    )]
    // SAFETY: host_statistics64 writes at most count integers into stats. Release
    // the send right acquired by mach_host_self, including on a failed read.
    let (result, page_size) = unsafe {
        let host = libc::mach_host_self();
        let result = libc::host_statistics64(
            host,
            libc::HOST_VM_INFO64,
            (&raw mut stats).cast(),
            &mut count,
        );
        mach_port_deallocate(libc::mach_task_self(), host);
        (result, libc::sysconf(libc::_SC_PAGESIZE))
    };
    // Kernels can return an older prefix of the SDK's statistics structure.
    let required_bytes =
        std::mem::offset_of!(libc::vm_statistics64, inactive_count) + size_of::<libc::natural_t>();
    let returned_bytes = count as usize * size_of::<libc::integer_t>();
    if result != libc::KERN_SUCCESS || returned_bytes < required_bytes || page_size <= 0 {
        return None;
    }
    // As in sysinfo's macOS estimator, free_count already includes speculative pages.
    let pages = u64::from(stats.active_count)
        + u64::from(stats.inactive_count)
        + u64::from(stats.free_count);
    Some(pages * page_size as u64)
}
