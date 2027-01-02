fn main() {
    println!("cargo:rerun-if-env-changed=TALETWILL_GPU_CATALOG");
    let catalog = std::env::var("TALETWILL_GPU_CATALOG").map_or_else(
        |_| "{}".to_owned(),
        |path| {
            println!("cargo:rerun-if-changed={path}");
            std::fs::read_to_string(path).expect("read Windows GPU catalog")
        },
    );
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join("windows-packages.json"), catalog).unwrap();
    let pins = "../.github/desktop-build.json";
    println!("cargo:rerun-if-changed={pins}");
    let pins: serde_json::Value = serde_json::from_slice(&std::fs::read(pins).unwrap()).unwrap();
    for (key, rev) in [
        ("SDK_REV", &pins["talechime"]),
        ("CUDA_REV", &pins["gpu"]["commit"]),
    ] {
        let sha = rev.as_str().unwrap();
        assert!(sha.len() == 40 && sha.bytes().all(|b| b.is_ascii_hexdigit()));
        println!("cargo:rustc-env={key}={}", &sha[..12]);
    }
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").expect("Cargo target OS");
    if target_os == "macos" {
        let tap = "src/voices/studio/capture/tap.m";
        println!("cargo:rerun-if-changed={tap}");
        println!("cargo:rustc-link-lib=framework=CoreAudio");
        println!("cargo:rustc-link-lib=framework=Foundation");
        // Without an explicit floor cc can target the build SDK, which folds
        // away @available and emits strong imports even for a 14.2-only API.
        let floor = if std::env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("aarch64") {
            "11.0"
        } else {
            "10.13"
        };
        cc::Build::new()
            .env("MACOSX_DEPLOYMENT_TARGET", floor)
            .file(tap)
            .flag("-fobjc-arc")
            .compile("listen_tap");
    }
    println!("cargo:rerun-if-env-changed=TALETWILL_UPDATE_CHANNEL");
    if target_os == "macos" && std::env::var("PROFILE").as_deref() == Ok("debug") {
        // Debug binaries linking all speech backends exceed the compact unwind
        // offset limit. The linker falls back to DWARF beyond that limit.
        println!("cargo:rustc-link-arg=-Wl,-no_warn_eh_frame_too_large");
    }
    if target_os == "windows" && std::env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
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
