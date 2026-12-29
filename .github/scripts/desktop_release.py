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

ROOT = Path(__file__).resolve().parents[2]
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


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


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


def cuda_libraries():
    cuda = Path(os.environ["CUDA_PATH"])
    # Match the NVRTC loader name and skip the alternate DLL shipped by CUDA 13.
    patterns = ("cudart64_*.dll", "cublas64_*.dll", "cublasLt64_*.dll",
                "curand64_*.dll", "nvrtc64_*_0.dll", "nvrtc-builtins64_*.dll")
    libraries = []
    root = cuda / "bin"
    # CUDA 13 Windows installations may place these runtime libraries in bin/x64.
    for pattern in patterns:
        matches = sorted(root.rglob(pattern))
        if len(matches) != 1 or not matches[0].is_file():
            raise SystemExit(f"Expected exactly one CUDA redistributable matching {pattern}: {matches}")
        libraries.append(matches[0])
    return libraries


def cuda_targets():
    targets = read_json(ROOT / "src-tauri/src/engine/cuda/targets.json")
    if not targets or not all(re.fullmatch(r"[0-9]{2,3}", value) for value in targets.values()):
        raise SystemExit("Invalid CUDA target map")
    return sorted(set(targets.values()), key=int)


def worker_specs():
    for target in cuda_targets():
        for runtime in ("cuda", "cudnn"):
            yield target, f"{runtime}-worker", f"taletwill-{runtime}-worker-{target}"


def linux_worker_config(workers):
    # Keep optional CUDA dependencies outside linuxdeploy's host library scan.
    return {"appimage": {"files": {
        f"/usr/libexec/taletwill/{worker.name}": str(worker) for worker in workers
    }}}


def check_ptx(worker, target):
    if not re.search(rb"\.target\s+sm_" + target.encode() + rb"[af]?\b", worker.read_bytes()):
        raise SystemExit(f"Missing embedded PTX for sm_{target}")


def build_cuda_workers(staging, platform, env, arch):
    if arch not in cuda_targets():
        raise ValueError("Unknown GPU architecture")
    windows = platform.endswith("-windows-msvc")
    target_dir = TAURI / "target"
    suffix = ".exe" if windows else ""
    built = target_dir / platform / "release" / f"taletwill-cuda-worker{suffix}"
    staged_dir = staging
    staged_dir.mkdir(parents=True, exist_ok=True)
    workers = []
    if windows:
        libraries = cuda_libraries()
        provided = {path.name.lower() for path in libraries} | {"nvcuda.dll"}
        for library in libraries:
            validate_windows_imports(library, provided)
    # cudaforge tracks CUDA_COMPUTE_CAP in both PTX and object cache keys.
    # Copy before rebuilding and verify the embedded PTX to reject a stale artifact.
    for target, feature, name in worker_specs():
        if target != arch:
            continue
        command(
            "cargo", "build", "--locked", "--release", "--target", platform,
            "--target-dir", str(target_dir), "--manifest-path", str(TAURI / "Cargo.toml"),
            "--bin", "taletwill-cuda-worker", "--features", feature,
            env=env | {"CUDA_COMPUTE_CAP": target},
        )
        worker = staged_dir / f"{name}{suffix}"
        shutil.copy(built, worker)
        check_ptx(worker, target)
        if windows:
            validate_windows_imports(worker, provided, cudnn=feature == "cudnn-worker")
        workers.append(worker)
    return workers


def validate_windows_imports(path, provided=(), *, cudnn=False):
    imports = command("dumpbin", "/DEPENDENTS", str(path), capture=True)
    dependencies = {name.lower() for name in re.findall(r"^\s+([\w.-]+\.dll)\s*$", imports, re.M | re.I)}
    if cudnn and "cudnn64_9.dll" not in dependencies:
        raise SystemExit(f"Missing cuDNN import in {path.name}")
    for library in sorted(dependencies):
        if library.startswith("cudnn"):
            if cudnn and library == "cudnn64_9.dll":
                continue
            raise SystemExit(f"Unexpected cuDNN import {library} in {path.name}")
        if library.startswith(("cuda", "nvcuda", "cublas", "curand", "nvrtc", "nvjitlink")):
            if library not in provided:
                raise SystemExit(f"Unexpected CUDA import {library} in {path.name}")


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


def host_file(target):
    binary = "taletwill.exe" if target == "windows-x86_64" else "taletwill"
    return TAURI / "target" / TARGETS[target] / "release" / binary


def host_identity(target, binary):
    return {"target": target, "tag": TAG, "sha256": digest(binary),
            "commit": command("git", "rev-parse", "HEAD", capture=True).strip(),
            "run": os.environ["GITHUB_RUN_ID"], "webview": os.environ["TALETWILL_WEBVIEW_DIGEST"],
            "publicKey": os.environ["TALETWILL_UPDATE_PUBLIC_KEY"].strip()}


def restore_host(target):
    binary = host_file(target)
    incoming = ROOT / "cpu" / binary.name
    if (incoming.is_symlink() or not incoming.is_file() or not incoming.stat().st_size
            or read_json(incoming.parent / "host.json") != host_identity(target, incoming)):
        raise SystemExit("Wrong CPU host digest or build identity")
    binary.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(incoming, binary)
    binary.chmod(0o755)


def attach_workers(config, target):
    from gpu_components import collect
    workers, components = collect(target, ROOT / "gpu")
    if target == "linux-x86_64":
        config["bundle"]["linux"] = linux_worker_config(workers)
    else:
        for worker in workers:
            config["bundle"]["resources"][str(worker)] = f"engine/{worker.name}"
    return workers, components


def build(target, output, *, host_only=False):
    version = release_version()
    prerelease = "-rc." in TAG
    if not host_only and not os.environ.get("TAURI_SIGNING_PRIVATE_KEY", "").strip():
        raise SystemExit("Missing updater signing private key")
    if not host_only and not os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "").strip():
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
        env.update(NO_STRIP="true", CARGO_PROFILE_RELEASE_LTO="false", CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16")
    components = []
    workers = []
    separate = target in ("windows-x86_64", "linux-x86_64")
    if separate and not host_only:
        workers, components = attach_workers(config, target)
        restore_host(target)
    operation = "bundle" if separate and not host_only else "build"
    args = [str(ROOT / "node_modules/@tauri-apps/cli/tauri.js"),
            operation, "--target", platform, "--config", str(config_file)]
    if host_only:
        args.append("--no-bundle")
    else:
        args.extend(["--bundles", BUNDLES[target]])
    if target == "linux-x86_64":
        args.append("--verbose")
    for license_file in (ROOT / "licenses").glob("*.txt"):
        config["bundle"]["resources"][str(license_file)] = f"licenses/{license_file.name}"
    write_json(config_file, config)
    if operation == "build":
        args.extend(["--", "--locked"])
    command("node", *args, env=env)
    if host_only:
        binary = host_file(target)
        shutil.copyfile(binary, output / binary.name)
        write_json(output / "host.json", host_identity(target, binary))
        return
    bundle_root = TAURI / "target" / platform / "release" / "bundle"
    install_name, update_name = files_by_target(version, target)
    if target == "darwin-aarch64":
        dmg = only_file(bundle_root / "dmg", "*.dmg")
        update = only_file(bundle_root / "macos", "*.app.tar.gz")
        check_macos_package(update, config.get("productName", "TaleTwill"))
        shutil.copyfile(dmg, output / install_name)
    elif target == "linux-x86_64":
        update = only_file(bundle_root / "appimage", "*.AppImage")
        command("bash", ".github/scripts/check_linux.sh", str(update), env=env)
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
        "sha256": {name: digest(output / name) for name in sorted({install_name, update_name, f"{update_name}.sig"})},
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
        names = {installer, update_file, sig}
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
    elif mode == "check-windows-host":
        validate_windows_imports(Path(args[0]))
    elif mode == "worker-names":
        print(*(name for _, _, name in worker_specs()))
    elif mode == "native-config":
        config = {"bundle": {"resources": {}}}
        attach_workers(config, args[0])
        write_json(ROOT / "gpu-native.json", config)
    elif mode in ("build", "host"):
        build(args[0], Path(args[1]).resolve(), host_only=mode == "host")
    elif mode == "assemble":
        assemble(*[Path(arg).resolve() for arg in args])
    else:
        raise SystemExit(f"Unknown mode {mode}")
