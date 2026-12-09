fn main() {
    println!("cargo:rerun-if-env-changed=CASTGLEAN_UPDATE_CHANNEL");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos")
        && std::env::var("PROFILE").as_deref() == Ok("debug")
    {
        // Debug binaries linking all speech backends exceed the compact unwind
        // offset limit. The linker falls back to DWARF beyond that limit.
        println!("cargo:rustc-link-arg=-Wl,-no_warn_eh_frame_too_large");
    }
    #[cfg(windows)]
    {
        // Integration tests link the dialog handlers but do not receive Tauri's
        // application manifest. TaskDialogIndirect requires Common Controls v6.
        let manifest =
            std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("windows-test.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!(
            "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
            manifest.display()
        );
    }
    tauri_build::build()
}
