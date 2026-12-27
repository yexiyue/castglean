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
    "windows-x86_64": "x86_64-pc-windows-msvc",
}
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


def requires_platform_certificate(tag):
    if not re.fullmatch(TAG_PATTERN, tag):
        raise SystemExit("Invalid release tag")
    return "-rc." not in tag and tag not in {"v0.1.0", "v0.2.0", "v0.2.1"}


def check_update_key(tag, public_key):
    if not public_key or not base64.b64decode(public_key, validate=True):
        raise SystemExit("Missing updater public key")
    pin = read_json(ROOT / ".github/desktop-build.json")["stable_update_public_key_sha256"]
    if not re.fullmatch("[0-9a-f]{64}", pin):
        raise SystemExit("Missing stable updater key pin")
    stable_key = hashlib.sha256(public_key.encode("ascii")).hexdigest() == pin
    if stable_key != ("-rc." not in tag):
        raise SystemExit("Updater key does not match the release channel")


def files_by_target(version, target):
    if target == "darwin-aarch64":
        return f"TaleTwill_{version}_aarch64.dmg", f"TaleTwill_{version}_aarch64.app.tar.gz"
    name = f"TaleTwill_{version}_x64-setup.exe"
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
    resources = {}
    root = cuda / "bin"
    # CUDA 13 Windows installations may place these runtime libraries in bin/x64.
    for pattern in patterns:
        matches = sorted(root.rglob(pattern))
        if len(matches) != 1 or not matches[0].is_file():
            raise SystemExit(f"Expected exactly one CUDA redistributable matching {pattern}: {matches}")
        path = matches[0]
        resources[str(path)] = path.name
    return resources


def build_cuda_worker(staging, platform, certified, env):
    target_dir = TAURI / "target"
    command(
        "cargo", "build", "--locked", "--release", "--target", platform,
        "--target-dir", str(target_dir), "--manifest-path", str(TAURI / "Cargo.toml"),
        "--bin", "castglean-cuda-worker", "--features", "cuda-worker", env=env,
    )
    built = target_dir / platform / "release" / "castglean-cuda-worker.exe"
    staged_dir = staging / "worker"
    staged_dir.mkdir(parents=True, exist_ok=True)
    worker = staged_dir / built.name
    shutil.copyfile(built, worker)
    runtimes = cuda_libraries()
    validate_windows_imports(worker, runtimes)
    pins = read_json(TAURI / "src/engine/cuda_runtime_assets.json")
    pinned = {item["name"]: item["sha256"] for package in pins["packages"] for item in package["files"]}
    if {name: digest(Path(path)) for path, name in runtimes.items()} != pinned:
        raise SystemExit("CUDA build libraries differ from the downloadable runtime")
    if certified:
        command(
            "signtool", "sign", "/sha1", env["WINDOWS_CERT_THUMBPRINT"],
            "/fd", "sha256", "/tr", "http://timestamp.digicert.com", "/td", "sha256", str(worker),
        )
        command("signtool", "verify", "/pa", "/tw", str(worker))
    return worker


def validate_windows_imports(executable, runtimes):
    bundled = {name.lower() for name in runtimes.values() if name.lower().endswith(".dll")}
    for path in [executable, *(Path(path) for path in runtimes if path.lower().endswith(".dll"))]:
        imports = command("dumpbin", "/DEPENDENTS", str(path), capture=True)
        for name in re.findall(r"^\s+([\w.-]+\.dll)\s*$", imports, re.M | re.I):
            library = name.lower()
            if library.startswith(("cuda", "nvcuda", "cublas", "curand", "nvrtc", "nvjitlink")):
                if library == "nvcuda.dll" and bundled:
                    continue
                if library not in bundled:
                    raise SystemExit(f"Unshipped CUDA import {name} in {path.name}")


def check_macos_package(dmg, archive, product_name, certified):
    with tempfile.TemporaryDirectory(prefix="castglean-macos-update-") as temp:
        command("tar", "-xf", str(archive), "-C", temp)
        app = Path(temp) / f"{product_name}.app"
        command("codesign", "--verify", "--deep", "--strict", str(app))
        if certified:
            command("xcrun", "stapler", "validate", str(app))
        contents = app / "Contents"
        with (contents / "Info.plist").open("rb") as info:
            executable = plistlib.load(info)["CFBundleExecutable"]
        if Path(executable).name != executable:
            raise SystemExit("Invalid app executable name in update archive")
        binary = contents / "MacOS" / executable
        if command("lipo", "-archs", str(binary), capture=True).split() != ["arm64"]:
            raise SystemExit(f"Expected an arm64 macOS executable: {binary}")
    if not certified:
        return
    validation = subprocess.run(
        ["xcrun", "stapler", "validate", str(dmg)], capture_output=True, text=True,
    )
    if validation.returncode:
        # The app is notarized by Tauri. Some bundler versions leave the DMG ticket to distribution CI.
        submission = subprocess.run([
            "xcrun", "notarytool", "submit", str(dmg), "--wait", "--output-format", "json",
            "--apple-id", os.environ["APPLE_ID"], "--password", os.environ["APPLE_PASSWORD"],
            "--team-id", os.environ["APPLE_TEAM_ID"],
        ], capture_output=True, text=True)
        # Keep credentials and the command with secret arguments out of error output.
        try:
            report = json.loads(submission.stdout)
        except ValueError:
            report = {}
        if submission.returncode or report.get("status") != "Accepted":
            raise SystemExit(f"DMG notarization not accepted (submission {report.get('id', 'unknown')})")
        command("xcrun", "stapler", "staple", str(dmg))
        command("xcrun", "stapler", "validate", str(dmg))


def build(target, output):
    version = release_version()
    prerelease = "-rc." in TAG
    certified = requires_platform_certificate(TAG)
    feed_tag = os.environ.get("RC_FEED_TAG", "")
    if prerelease and not (re.fullmatch(TAG_PATTERN, feed_tag) and "-rc." in feed_tag):
        raise SystemExit("Candidate requires an explicit candidate feed tag")
    feed = f"download/{feed_tag}" if prerelease else "latest/download"
    if not os.environ.get("TAURI_SIGNING_PRIVATE_KEY", "").strip():
        raise SystemExit("Missing updater signing private key")
    if not os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", "").strip():
        raise SystemExit("Missing updater signing private key password")
    public_key = os.environ["CASTGLEAN_UPDATE_PUBLIC_KEY"].strip()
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
            "endpoints": [f"https://github.com/{REPOSITORY}/releases/{feed}/taletwill.json"],
        }},
    }
    if prerelease:
        config["identifier"] = "com.yexiyue.castglean.rc"
        config["productName"] = "TaleTwill RC"
    if target == "darwin-aarch64" and not certified:
        config["bundle"]["macOS"] = {"signingIdentity": "-"}
    if target.startswith("windows-"):
        windows = {"nsis": {"installMode": "currentUser"}}
        if certified:
            windows.update(
                certificateThumbprint=os.environ["WINDOWS_CERT_THUMBPRINT"],
                digestAlgorithm="sha256",
                timestampUrl="http://timestamp.digicert.com",
                tsp=True,
            )
        config["bundle"]["windows"] = windows
    if target == "darwin-aarch64" and certified:
        for name in ("APPLE_CERTIFICATE", "APPLE_CERTIFICATE_PASSWORD", "APPLE_SIGNING_IDENTITY",
                     "APPLE_ID", "APPLE_PASSWORD", "APPLE_TEAM_ID"):
            if not os.environ.get(name, "").strip():
                raise SystemExit(f"Missing stable macOS signing setting {name}")
    config_file = staging / f"{target}.json"
    # Tauri treats even an empty APPLE_CERTIFICATE as an import request.
    env = {key: value for key, value in os.environ.items()
           if certified or not key.startswith("APPLE_")}
    env["CASTGLEAN_UPDATE_CHANNEL"] = "candidate" if prerelease else "stable"
    platform = TARGETS[target]
    if target == "windows-x86_64":
        worker = build_cuda_worker(staging, platform, certified, env)
        config["bundle"]["resources"][str(worker)] = f"engine/{worker.name}"
    bundle = "app,dmg" if target == "darwin-aarch64" else "nsis"
    args = [str(ROOT / "node_modules/@tauri-apps/cli/tauri.js"),
            "build", "--target", platform, "--bundles", bundle, "--config", str(config_file)]
    for license_file in (ROOT / "licenses").glob("*.txt"):
        config["bundle"]["resources"][str(license_file)] = f"licenses/{license_file.name}"
    write_json(config_file, config)
    command("node", *args, "--", "--locked", env=env)
    bundle_root = TAURI / "target" / platform / "release" / "bundle"
    install_name, update_name = files_by_target(version, target)
    if install_name != update_name:
        dmg = only_file(bundle_root / "dmg", "*.dmg")
        update = only_file(bundle_root / "macos", "*.app.tar.gz")
        check_macos_package(dmg, update, config.get("productName", "TaleTwill"), certified)
        shutil.copyfile(dmg, output / install_name)
    else:
        update = only_file(bundle_root / "nsis", "*-setup.exe")
        executable = bundle_root.parent / "castglean.exe"
        if certified:
            command("signtool", "verify", "/pa", "/tw", str(executable))
            command("signtool", "verify", "/pa", "/tw", str(update))
        validate_windows_imports(executable, {})
    shutil.copyfile(update, output / update_name)
    signature = only_file(update.parent, f"{update.name}.sig")
    shutil.copyfile(signature, output / f"{update_name}.sig")
    write_json(output / "target.json", {
        "target": target, "platform": platform, "tag": TAG,
        "commit": command("git", "rev-parse", "HEAD", capture=True).strip(),
        "talechime": command("git", "-C", "../talechime", "rev-parse", "HEAD", capture=True).strip(),
        "run": os.environ["GITHUB_RUN_ID"], "runner": os.environ.get("ImageOS"),
        "updaterPublicKey": public_key,
        "platformCertificateRequired": certified,
        "imageVersion": os.environ.get("ImageVersion"),
        "toolchain": command("rustc", "--version", capture=True).strip(),
        "cuda": command("nvcc", "--version", capture=True).strip() if target == "windows-x86_64" else None,
        "cudaComputeCapability": os.environ.get("CUDA_COMPUTE_CAP") if target == "windows-x86_64" else None,
        "sha256": {name: digest(output / name) for name in sorted({install_name, update_name, f"{update_name}.sig"})},
    })


def verify_update(package, signature, public_key, version):
    with tempfile.TemporaryDirectory(prefix="castglean-updater-") as temp:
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
    marker = "<!-- castglean-update"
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
        if manifest["platformCertificateRequired"] is not requires_platform_certificate(TAG):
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
        "castglean": update_display(notes, {
            target: (output / files_by_target(version, target)[1]).stat().st_size for target in TARGETS
        }),
        "version": version, "notes": summary, "pub_date": source_date, "platforms": platforms,
    })
    verify_feed(output, version, signing_key)
    # Existing CastGlean clients require the original repository AND exact asset names.
    # Keep the legacy feed separate so new installations never depend on the redirect.
    legacy = read_json(output / "taletwill.json")
    for target, item in legacy["platforms"].items():
        current = files_by_target(version, target)[1]
        alias = current.replace("TaleTwill_", "CastGlean_", 1)
        shutil.copyfile(output / current, output / alias)
        if digest(output / current) != digest(output / alias):
            raise SystemExit(f"Invalid update alias for {target}")
        item["url"] = f"https://github.com/yexiyue/castglean/releases/download/{TAG}/{alias}"
    write_json(output / "latest.json", legacy)
    write_json(output / "build-manifest.json", {"tag": TAG, "targets": manifests})
    shutil.copyfile(ROOT / ".github/release-notes/THIRD-PARTY.md", output / "THIRD-PARTY.md")
    shutil.copyfile(ROOT / "LICENSE", output / "TaleTwill-LICENSE.txt")
    with (output / "SHA256SUMS").open("w", encoding="utf-8") as checksums:
        for path in sorted(p for p in output.iterdir() if p.name != "SHA256SUMS"):
            checksums.write(f"{digest(path)}  {path.name}\n")


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "certificates":
        release_version()
        print(str(requires_platform_certificate(TAG)).lower())
    elif mode == "build":
        build(args[0], Path(args[1]).resolve())
    elif mode == "assemble":
        assemble(*[Path(arg).resolve() for arg in args])
    else:
        raise SystemExit(f"Unknown mode {mode}")
