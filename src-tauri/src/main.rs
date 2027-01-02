// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[path = "engine/probe.rs"]
mod probe;
fn main() {
    #[cfg(any(feature = "vulkan", target_os = "macos"))]
    if std::env::args_os().nth(1).as_deref()
        == Some(std::ffi::OsStr::new("--taletwill-device-check"))
    {
        let backend = std::env::args_os().nth(2).unwrap_or_default();
        std::process::exit(
            if probe::check(&backend.to_string_lossy()).unwrap_or(false) {
                0
            } else {
                1
            },
        );
    }
    taletwill_lib::run()
}
