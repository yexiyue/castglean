"""Build and assemble tagged desktop releases. Publish only the checked draft."""
import base64
import hashlib
import json
import os
import plistlib
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

import gpu_components
from release_files import ROOT, digest, read_json, write_json

TAURI = ROOT / "src-tauri"
REPOSITORY = "yexiyue/taletwill"
TAG = os.environ.get("RELEASE_TAG", "")
TARGETS = {
    "darwin-aarch64": "aarch64-apple-darwin",
    "linux-x86_64": "x86_64-unknown-linux-gnu",
    "windows-x86_64": "x86_64-pc-windows-msvc",
}
BUNDLES = {"darwin-aarch64": "app,dmg", "linux-x86_64": "appimage", "windows-x86_64": "nsis"}
TAG_PATTERN = r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-rc\.([1-9][0-9]*))?"


def command(*args, capture=False, env=None):
    executable = shutil.which(args[0]) or args[0]
    return subprocess.run(
        [executable, *args[1:]], cwd=ROOT, check=True,
        text=True, capture_output=capture, env=env,
    ).stdout


def release_version():
    if not re.fullmatch(TAG_PATTERN, TAG):
        raise SystemExit("Expected a stable or rc SemVer tag")
    version = TAG[1:]
    import tomllib
    manifest = tomllib.loads((TAURI / "Cargo.toml").read_text(encoding="utf-8"))
    lock = tomllib.loads((TAURI / "Cargo.lock").read_text(encoding="utf-8"))
    locked = [p["version"] for p in lock["package"] if p["name"] == manifest["package"]["name"]]
    versions = (read_json(TAURI / "tauri.conf.json")["version"],
                read_json(ROOT / "package.json")["version"], manifest["package"]["version"])
    if locked != [version] or any(value != version for value in versions):
        raise SystemExit(f"Tag {TAG} disagrees with app versions {versions} or locked version {locked}")
    if not (ROOT / f".github/release-notes/{TAG}.md").is_file():
        raise SystemExit(f"Missing reviewed release notes for {TAG}")
    return version


def check_update_key(tag, public_key):
    if not public_key or not base64.b64decode(public_key, validate=True):
        raise SystemExit("Missing updater public key")
    pin = read_json(ROOT / ".github/desktop-build.json")["stable_update_public_key_sha256"]
    if not re.fullmatch("[0-9a-f]{64}", pin):
        raise SystemExit("Missing stable updater key pin")
    stable_key = hashlib.sha256(public_key.encode("ascii")).hexdigest() == pin
    if stable_key != ("-rc." not in tag):
        raise SystemExit("Updater key does not match the release channel")


def cloud_channel(version):
    if not re.fullmatch(TAG_PATTERN, f"v{version}"):
        raise SystemExit("Invalid cloud release version")
    return "candidate" if "-rc." in version else "stable"


def cloud_url(version, filename):
    return (f"https://cdn.crabnebula.app/download/{REPOSITORY}/latest/"
            f"{filename}?channel={cloud_channel(version)}")


def files_by_target(version, target):
    if target == "darwin-aarch64":
        return f"TaleTwill_{version}_aarch64.dmg", f"TaleTwill_{version}_aarch64.app.tar.gz"
    suffix = {"linux-x86_64": "amd64.AppImage", "windows-x86_64": "x64-setup.exe"}[target]
    name = f"TaleTwill_{version}_{suffix}"
    return name, name


def only_file(directory, pattern):
    files = list(directory.glob(pattern))
    if len(files) != 1 or not files[0].is_file() or not files[0].stat().st_size:
        raise SystemExit(f"Expected exactly one nonempty {pattern} in {directory}")
    return files[0]


def linux_worker_config(workers):
    # Keep optional CUDA dependencies outside linuxdeploy's host library scan.
    return {"appimage": {"files": {
        f"/usr/libexec/taletwill/{worker.name}": str(worker) for worker in workers
    }}}


def validate_windows_imports(path):
    imports = command("dumpbin", "/DEPENDENTS", str(path), capture=True)
    for library in re.findall(r"^\s+([\w.-]+\.dll)\s*$", imports, re.M | re.I):
        if library.lower().startswith(("amdhip", "hipblas", "rocblas", "miopen", "vulkan-")):
            raise SystemExit(f"Unexpected GPU runtime import {library} in the CPU host")
        if library.lower().startswith(("cuda", "nvcuda", "cublas", "curand", "nvrtc", "nvjitlink", "cudnn")):
            raise SystemExit(f"Unexpected CUDA import {library} in the CPU host")


def check_macos_package(archive, product_name):
    with tempfile.TemporaryDirectory(prefix="taletwill-macos-update-") as temp:
        command("tar", "-xf", str(archive), "-C", temp)
        app = Path(temp) / f"{product_name}.app"
        command("codesign", "--verify", "--deep", "--strict", str(app))
        contents = app / "Contents"
        with (contents / "Info.plist").open("rb") as info:
            executable = plistlib.load(info)["CFBundleExecutable"]
        if Path(executable).name != executable:
            raise SystemExit("Invalid app executable name in update archive")
        binary = contents / "MacOS" / executable
        if command("lipo", "-archs", str(binary), capture=True).split() != ["arm64"]:
            raise SystemExit(f"Expected an arm64 macOS executable: {binary}")


def build_rocm():
    """An explicit SDK build is independent of Tauri and its Cargo features."""
    arches = os.environ.get("CANDLE_ROCM_ARCHS")
    if not arches:
        return
    if not re.fullmatch(r"gfx[0-9a-f]{3,4}(,gfx[0-9a-f]{3,4})*", arches):
        raise SystemExit("Invalid CANDLE_ROCM_ARCHS")
    if os.environ.get("CANDLE_ROCM_CHECK_ONLY") or not os.environ.get("ROCM_PATH"):
        raise SystemExit("Packaging requires a real ROCm SDK")
    target = TARGETS["windows-x86_64"]
    directory = TAURI / "target" / "rocm-worker"
    command("cargo", "build", "--locked", "--release", "--manifest-path", str(TAURI / "Cargo.toml"),
            "-p", "taletwill-rocm", "--features", "hip", "--target", target, "--target-dir", str(directory))
    worker = directory / target / "release" / "taletwill-rocm.exe"
    files = [worker, worker.with_name("candle-rocm-probe.exe")]
    for binary in files:
        imports = command("dumpbin", "/DEPENDENTS", str(binary), capture=True)
        if not re.search(r"^\s+amdhip64_7\.dll\s*$", imports, re.M | re.I):
            raise SystemExit(f"{binary.name} must link HIP 7")
    return files


def windows_packages(workers, output):
    """Only immutable download identities enter the signed desktop executable."""
    groups = {worker.stem.removeprefix("talechime-"): [worker] for worker in workers}
    rocm = build_rocm()
    if rocm:
        groups["rocm"] = rocm
    pins = {}
    for key, files in groups.items():
        package = output / f"taletwill-{key}-windows-x64.zip"
        with zipfile.ZipFile(package, "x", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            for file in files:
                entry = zipfile.ZipInfo(file.name)
                archive.writestr(entry, file.read_bytes(), compress_type=zipfile.ZIP_DEFLATED)
        pins[key] = {
            "url": f"https://github.com/{REPOSITORY}/releases/download/{TAG}/{package.name}",
            "bytes": package.stat().st_size, "sha256": digest(package),
            "files": {file.name: digest(file) for file in files},
        }
    return pins


def attach_workers(config, target):
    workers, components = gpu_components.collect(target, ROOT / "gpu")
    # Both architectures use the same target's Cargo features and licenses.
    notices = workers[0].with_name("licenses.zip")
    config["bundle"]["resources"][str(notices)] = "licenses/TaleChime-GPU.zip"
    if target == "linux-x86_64":
        config["bundle"]["linux"] = linux_worker_config(workers)
    return workers, components


def build(target, output):
    version = release_version()
    prerelease = "-rc." in TAG
    if not os.environ.get("TAURI_SIGNING_PRIVATE_KEY", "").strip():
        raise SystemExit("Missing updater signing private key")
    if not os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "").strip():
        raise SystemExit("Missing updater signing private key password")
    public_key = os.environ["TALETWILL_UPDATE_PUBLIC_KEY"].strip()
    check_update_key(TAG, public_key)

    output.mkdir(parents=True, exist_ok=False)
    staging = TAURI / "target" / "desktop-release-config"
    staging.mkdir(parents=True, exist_ok=True)
    config = {
        "bundle": {
            "createUpdaterArtifacts": True,
            "resources": {str(ROOT / "LICENSE"): "TaleTwill-LICENSE.txt",
                          str(ROOT / ".github/release-notes/THIRD-PARTY.md"): "THIRD-PARTY.md"},
        },
        "plugins": {"updater": {
            "pubkey": public_key,
            "requireSignedVersion": True,
            "endpoints": [cloud_url(version, "updater.json")],
        }},
    }
    if prerelease:
        config["identifier"] = "com.yexiyue.castglean.rc"
        config["productName"] = "TaleTwill RC"
    if target == "darwin-aarch64":
        config["bundle"]["macOS"] = {"signingIdentity": "-"}
    config_file = staging / f"{target}.json"
    # Tauri treats even an empty APPLE_CERTIFICATE as an import request.
    env = {key: value for key, value in os.environ.items()
           if not key.startswith("APPLE_")}
    env["TALETWILL_UPDATE_CHANNEL"] = cloud_channel(version)
    platform = TARGETS[target]
    if target == "linux-x86_64":
        env["NO_STRIP"] = "true"
    for name in ("NOTICE", "LICENSE-APACHE", "LICENSE-MIT"):
        source = ROOT.parent / "talechime" / "docs" / "legal" / "candle" / name
        config["bundle"]["resources"][str(source)] = f"licenses/candle/{name}"
    workers, components = ([], []) if target == "darwin-aarch64" else attach_workers(config, target)
    extra = set()
    if target == "windows-x86_64":
        pins = windows_packages(workers, output)
        catalog = staging / "windows-packages.json"
        write_json(catalog, pins)
        env["TALETWILL_GPU_CATALOG"] = str(catalog.resolve())
        env.pop("ROCM_PATH", None)
        env.pop("CANDLE_ROCM_ARCHS", None)
        extra = {p.name for p in output.glob("*.zip")}
    args = [str(ROOT / "node_modules/@tauri-apps/cli/tauri.js"),
            "build", "--target", platform, "--config", str(config_file), "--bundles", BUNDLES[target]]
    for license_file in (ROOT / "licenses").glob("*.txt"):
        config["bundle"]["resources"][str(license_file)] = f"licenses/{license_file.name}"
    write_json(config_file, config)
    command("node", *args, "--", "--locked", env=env)
    bundle_root = TAURI / "target" / platform / "release" / "bundle"
    install_name, update_name = files_by_target(version, target)
    if target == "darwin-aarch64":
        dmg = only_file(bundle_root / "dmg", "*.dmg")
        update = only_file(bundle_root / "macos", "*.app.tar.gz")
        check_macos_package(update, config.get("productName", "TaleTwill"))
        shutil.copyfile(dmg, output / install_name)
    elif target == "linux-x86_64":
        update = only_file(bundle_root / "appimage", "*.AppImage")
    else:
        update = only_file(bundle_root / "nsis", "*-setup.exe")
        executable = bundle_root.parent / "taletwill.exe"
        validate_windows_imports(executable)
    shutil.copyfile(update, output / update_name)
    signature = only_file(update.parent, f"{update.name}.sig")
    shutil.copyfile(signature, output / f"{update_name}.sig")
    write_json(output / "target.json", {
        "target": target, "platform": platform, "tag": TAG,
        "commit": command("git", "rev-parse", "HEAD", capture=True).strip(),
        "talechime": command("git", "-C", "../talechime", "rev-parse", "HEAD", capture=True).strip(),
        "run": os.environ["GITHUB_RUN_ID"], "runner": os.environ.get("ImageOS"),
        "updaterPublicKey": public_key,
        "platformCertificateRequired": False,
        "imageVersion": os.environ.get("ImageVersion"),
        "toolchain": command("rustc", "--version", capture=True).strip(),
        "cuda": components[0]["nvcc"] if components else None,
        "cudaWorkers": [w.name for w in workers],
        "gpuComponents": components,
        "nativePackages": sorted(extra),
        "sha256": {name: digest(output / name) for name in sorted({install_name, update_name, f"{update_name}.sig"} | extra)},
    })


def verify_update(package, signature, public_key, version):
    with tempfile.TemporaryDirectory(prefix="taletwill-updater-") as temp:
        directory = Path(temp)
        key_path = directory / "updater.pub"
        key_path.write_bytes(base64.b64decode(public_key, validate=True))
        signature_path = directory / "updater.sig"
        decoded = base64.b64decode(signature, validate=True)
        signature_path.write_bytes(decoded)
        comments = [line for line in decoded.decode("utf-8").splitlines() if line.startswith("trusted comment: ")]
        if len(comments) != 1 or f"version:{version}" not in comments[0].split("\t"):
            raise SystemExit(f"Missing signed version on {package.name}")
        command("minisign", "-V", "-q", "-p", str(key_path), "-x", str(signature_path), "-m", str(package))


def update_display(notes, sizes):
    """Old notes remain usable. An explicit block must cover both locales and targets."""
    marker = "<!-- taletwill-update"
    display = {"schema": 1, "size_bytes": sizes}
    if marker not in notes:
        return display
    payload, end, _ = notes.split(marker, 1)[1].partition("-->")
    if not end or notes.count(marker) != 1:
        raise SystemExit("Invalid update display block")
    data = json.loads(payload)
    try:
        for locale in ("zh", "en"):
            items = data["highlights"][locale]
            if not isinstance(items, list) or not 1 <= len(items) <= 3:
                raise ValueError
            for item in items + [data["notices"][target][locale] for target in TARGETS]:
                if not isinstance(item, str) or not item.strip() or len(item) > 240:
                    raise ValueError
    except (TypeError, KeyError, ValueError):
        raise SystemExit("Incomplete update highlights or platform notices") from None
    return {**display, "highlights": data["highlights"], "notices": data["notices"]}


def verify_feed(output, version, public_key):
    """Validate what the updater will read, including its exact download destinations."""
    feed = read_json(output / "taletwill.json")
    if feed["version"] != version or set(feed["platforms"]) != set(TARGETS):
        raise SystemExit("Unexpected updater version or platforms")
    for target, platform in feed["platforms"].items():
        _, name = files_by_target(version, target)
        expected = f"https://github.com/{REPOSITORY}/releases/download/v{version}/{name}"
        if platform["url"] != expected:
            raise SystemExit(f"Unexpected update URL for {target}")
        signature = (output / f"{name}.sig").read_text(encoding="utf-8").strip()
        if not signature or platform["signature"] != signature:
            raise SystemExit(f"Invalid updater signature reference for {target}")
        if "castglean" in feed and feed["castglean"]["size_bytes"][target] != (output / name).stat().st_size:
            raise SystemExit("Update package size mismatch")
        verify_update(output / name, signature, public_key, version)


def cloud_feed(output, version):
    # Only destinations may differ from the verified, localized archive feed.
    cloud = read_json(output / "taletwill.json")
    for target, entry in cloud["platforms"].items():
        entry["url"] = cloud_url(version, files_by_target(version, target)[1])
    return cloud


def assemble(inbox, output):
    version = release_version()
    output.mkdir(parents=True, exist_ok=False)
    notes = (ROOT / f".github/release-notes/{TAG}.md").read_text(encoding="utf-8")
    summary = notes.strip().split("\n\n", 1)[0]
    base_url = f"https://github.com/{REPOSITORY}/releases/download/{TAG}"
    platforms, manifests = {}, {}
    signing_key = None
    commit = command("git", "rev-parse", "HEAD", capture=True).strip()
    pinned_engine = read_json(ROOT / ".github/desktop-build.json")["talechime"]
    for target in TARGETS:
        staging = inbox / target
        manifest = read_json(staging / "target.json")
        if (manifest["target"], manifest["platform"], manifest["tag"], manifest["commit"],
                manifest["talechime"], manifest["run"]) != (
            target, TARGETS[target], TAG, commit, pinned_engine, os.environ["GITHUB_RUN_ID"]
        ):
            raise SystemExit(f"Build identity mismatch for {target}")
        installer, update_file = files_by_target(version, target)
        sig = f"{update_file}.sig"
        extra = set(manifest.get("nativePackages", []))
        if extra or target == "windows-x86_64":
            expected = {f"taletwill-{kind}-{arch}-windows-x64.zip"
                        for arch in gpu_components.pins()["arches"] for kind in ("cuda", "cudnn")}
            if target != "windows-x86_64" or extra != expected | {"taletwill-rocm-windows-x64.zip"}:
                raise SystemExit("Unexpected native package set")
        names = {installer, update_file, sig} | extra
        if (names != set(manifest["sha256"])
                or {p.name for p in staging.iterdir()} != names | {"target.json"}):
            raise SystemExit(f"Unexpected manifest files for {target}")
        for name in sorted(names):
            path = staging / name
            if (path.is_symlink() or not path.is_file() or not path.stat().st_size
                    or digest(path) != manifest["sha256"][name] or (output / name).exists()):
                raise SystemExit(f"Invalid or duplicate asset {name}")
            shutil.copyfile(path, output / name)
        signature = (output / sig).read_text(encoding="utf-8").strip()
        if manifest["platformCertificateRequired"] is not False:
            raise SystemExit(f"Wrong platform signing policy for {target}")
        check_update_key(TAG, manifest["updaterPublicKey"])
        if signing_key is None:
            signing_key = manifest["updaterPublicKey"]
        if manifest["updaterPublicKey"] != signing_key:
            raise SystemExit(f"Conflicting updater key for {target}")
        platforms[target] = {"signature": signature, "url": f"{base_url}/{update_file}"}
        manifests[target] = manifest
    source_date = command("git", "show", "-s", "--format=%cI", capture=True).strip()
    write_json(output / "taletwill.json", {
        # TaleTwill 0.3.0 reads this field for localized notes and download sizes.
        "castglean": update_display(notes, {
            target: (output / files_by_target(version, target)[1]).stat().st_size for target in TARGETS
        }),
        "version": version, "notes": summary, "pub_date": source_date, "platforms": platforms,
    })
    verify_feed(output, version, signing_key)
    write_json(output / "updater.json", cloud_feed(output, version))
    write_json(output / "build-manifest.json", {"tag": TAG, "targets": manifests})
    shutil.copyfile(ROOT / ".github/release-notes/THIRD-PARTY.md", output / "THIRD-PARTY.md")
    shutil.copyfile(ROOT / "LICENSE", output / "TaleTwill-LICENSE.txt")
    with (output / "SHA256SUMS").open("w", encoding="utf-8") as checksums:
        for path in sorted(p for p in output.iterdir() if p.name != "SHA256SUMS"):
            checksums.write(f"{digest(path)}  {path.name}\n")


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "validate":
        release_version()
        update_display((ROOT / f".github/release-notes/{TAG}.md").read_text(encoding="utf-8"), {})
    elif mode == "build":
        build(args[0], Path(args[1]).resolve())
    elif mode == "assemble":
        assemble(*[Path(arg).resolve() for arg in args])
    else:
        raise SystemExit(f"Unknown mode {mode}")
