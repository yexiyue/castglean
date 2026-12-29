"""Content-addressed CUDA components, built without release credentials."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

import desktop_release as release

ROOT = release.ROOT
# The worker links taletwill_lib, so chapter synthesis, model routing and all
# path dependencies are inputs too. Deliberately exclude the WebView and tag.
INPUTS = ("src-tauri", "crates", ".cargo", ".github/desktop-build.json",
          ".github/actions/desktop-toolchain", ".github/scripts/setup_cuda.py",
          ".github/scripts/desktop_release.py", ".github/scripts/gpu_components.py",
          ".github/workflows/desktop-workers.yml", ".github/workflows/windows-native.yml",
          ".github/workflows/linux-native.yml", ".github/workflows/desktop-release.yml")
VERSIONS = {
    "src-tauri/Cargo.toml": rb'(\[package\]\s+name = "taletwill"\s+version = ")[^"]+"',
    "src-tauri/Cargo.lock": rb'(\[\[package\]\]\s+name = "taletwill"\s+version = ")[^"]+"',
    "src-tauri/tauri.conf.json": rb'(?m)^(  "version": ")[^"]+"',
}
PLATFORMS = {"windows-x86_64": "windows-native.yml", "linux-x86_64": "linux-native.yml"}


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


def neutral(path, data):
    # Only for the GPU checkout. The CPU host carries the actual app version.
    result, count = re.subn(VERSIONS[path], rb'\g<1>0.0.0"', data)
    if count != 1:
        raise ValueError(f"Unexpected app version field in {path}")
    return result


def identity(target, arch, revision="HEAD"):
    if target not in PLATFORMS or arch not in release.cuda_targets():
        raise ValueError("Unknown GPU target")
    h = hashlib.sha256(f"{target}/sm{arch}\0".encode())
    for item in git("ls-tree", "-r", "-z", revision, "--", *INPUTS).split(b"\0"):
        if not item:
            continue
        metadata, name = item.split(b"\t", 1)
        path = name.decode()
        if path in VERSIONS:
            data = neutral(path, git("show", f"{revision}:{path}"))
            metadata = metadata.split()[0] + b" " + hashlib.sha256(data).digest()
        h.update(metadata + b"\t" + name + b"\0")
    return h.hexdigest()


def worker_files(target, arch):
    suffix = ".exe" if target == "windows-x86_64" else ""
    return [name + suffix for cap, _, name in release.worker_specs() if cap == arch]


def verify(directory, target, arch):
    names = worker_files(target, arch)
    files = [directory / name for name in names]
    if (directory.is_symlink() or {p.name for p in directory.iterdir()} != {*names, "component.json"}
            or any(p.is_symlink() or not p.is_file() for p in directory.iterdir())):
        raise ValueError("Unexpected GPU component files")
    info = release.read_json(directory / "component.json")
    if ((info["target"], info["arch"], info["key"]) != (target, arch, identity(target, arch))
            or not re.fullmatch("[0-9a-f]{40}", info["commit"])
            or not re.fullmatch("[0-9]+", info["run"])
            or not info["nvcc"]
            or info["sha256"] != {p.name: release.digest(p) for p in files}):
        raise ValueError("GPU component identity or digest mismatch")
    for path in files:
        release.check_ptx(path, arch)
        path.chmod(0o755)  # upload-artifact drops Unix execute bits.
    return info


def collect(target, root):
    expected = release.cuda_targets()
    if root.is_symlink() or {p.name for p in root.iterdir()} != set(expected):
        raise ValueError("Incomplete or unexpected GPU architecture set")
    records = [verify(root / arch, target, arch) for arch in expected]
    paths = [root / entry["arch"] / name for entry in records for name in entry["sha256"]]
    return paths, records


def build(target, arch, directory):
    if os.environ.get("GITHUB_ACTIONS") != "true" or directory.exists():
        raise SystemExit("Use a disposable GitHub Actions checkout for worker builds")
    key = identity(target, arch)
    for name in VERSIONS:
        path = ROOT / name
        path.write_bytes(neutral(name, git("show", "HEAD:" + name)))
    env = dict(os.environ)
    if target == "linux-x86_64":
        env.update(CARGO_PROFILE_RELEASE_LTO="false", CARGO_PROFILE_RELEASE_CODEGEN_UNITS="16")
    paths = release.build_cuda_workers(directory, release.TARGETS[target], env, arch)
    release.write_json(directory / "component.json", {
        "target": target, "arch": arch, "key": key,
        "commit": git("rev-parse", "HEAD").decode().strip(), "run": os.environ["GITHUB_RUN_ID"],
        "nvcc": release.command("nvcc", "--version", capture=True).strip(),
        "sha256": {p.name: release.digest(p) for p in paths},
    })
    verify(directory, target, arch)


def api(endpoint, **kwargs):
    return subprocess.run(["gh", "api", f"repos/{release.REPOSITORY}/actions/{endpoint}"],
                          check=True, timeout=180, **kwargs)


def trusted(run, target, arch, key):
    sha = run["head_sha"]
    return (run["event"] == "push" and run["conclusion"] == "success"
            and run["head_branch"] in ("develop", "main")
            and run["head_repository"]["full_name"] == release.REPOSITORY
            and run["path"] == ".github/workflows/" + PLATFORMS[target]
            and re.fullmatch("[0-9a-f]{40}", sha)
            and subprocess.run(["git", "merge-base", "--is-ancestor", sha, "HEAD"], cwd=ROOT,
                               stderr=subprocess.DEVNULL).returncode == 0
            and identity(target, arch, sha) == key)


def restore(target, arch, key, name, directory):
    # GitHub branch caches cannot transfer develop builds to a tag. Accept
    # immutable artifacts only from successful, matching native push runs.
    entries = json.loads(api(f"artifacts?name={name}&per_page=20", capture_output=True).stdout)
    for item in entries["artifacts"]:
        if item["expired"] or item["name"] != name or not item.get("digest"):
            continue
        run_id = int(item["workflow_run"]["id"])
        run = json.loads(api(f"runs/{run_id}", capture_output=True).stdout)
        if not trusted(run, target, arch, key):
            continue
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / "workers.zip"
            with archive.open("wb") as out:
                api(f"artifacts/{int(item['id'])}/zip", stdout=out)
            if "sha256:" + release.digest(archive) != item["digest"]:
                raise ValueError("Wrong GPU archive digest")
            with zipfile.ZipFile(archive) as bundle:
                names = [*worker_files(target, arch), "component.json"]
                if sorted(bundle.namelist()) != sorted(f"{arch}/{n}" for n in names):
                    raise ValueError("Unexpected GPU archive entries")
                directory.mkdir(parents=True)
                for filename in names:
                    with bundle.open(f"{arch}/{filename}") as src, (directory / filename).open("wb") as dst:
                        shutil.copyfileobj(src, dst)
            info = verify(directory, target, arch)
            if info["commit"] != run["head_sha"] or info["run"] != str(run_id):
                raise ValueError("Wrong component producer")
            print(f"Reused {name} from run {run_id}")
            return True
    return False


def prepare(target, arch, directory):
    if directory.exists():
        raise ValueError("GPU staging directory must start empty")
    key = identity(target, arch)
    name = f"gpu-{target}-{arch}-{key}"
    hit = False
    if os.environ.get("GITHUB_REPOSITORY") == release.REPOSITORY:
        try:
            hit = restore(target, arch, key, name, directory)
        except (subprocess.SubprocessError, OSError, ValueError, KeyError, zipfile.BadZipFile, SystemExit) as error:
            print(f"::warning::GPU reuse unavailable ({type(error).__name__}), rebuilding")
            if directory.exists():
                shutil.rmtree(directory)
    print(f"{name}: {'reused' if hit else 'building from source'}")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        print(f"name={name}", file=out)
        print(f"hit={str(hit).lower()}", file=out)


if __name__ == "__main__":
    mode, target, arch = sys.argv[1:]
    directory = ROOT / "gpu" / arch
    if target not in PLATFORMS or arch not in release.cuda_targets():
        raise SystemExit("Unexpected GPU target")
    if mode == "prepare":
        prepare(target, arch, directory)
    elif mode == "build":
        build(target, arch, directory)
    else:
        raise SystemExit("Unknown component operation")
