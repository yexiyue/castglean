"""Consume TaleChime GPU releases. No Cargo, CUDA toolkit or desktop git history."""
import concurrent.futures
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

from release_files import ROOT, digest, read_json

REPO = "yexiyue/talechime"
WORKFLOW = f"{REPO}/.github/workflows/gpu-engine.yml"


def pins():
    pin = read_json(ROOT / ".github/desktop-build.json")["gpu"]
    if (not re.fullmatch("[0-9a-f]{40}", pin["commit"])
            or not isinstance(pin["protocol"], int) or pin["protocol"] < 1
            or not pin["arches"] or len(set(pin["arches"])) != len(pin["arches"])
            or not all(re.fullmatch("[0-9]{2,3}", arch) for arch in pin["arches"])):
        raise ValueError("Invalid TaleChime GPU pin")
    return pin


def check_sdk(sdk):
    """Fail before bundling if the pinned SDK cannot talk to every packaged engine."""
    pin = pins()
    isolated = sdk / "crates/talechime/src/isolated"
    protocol = (isolated / "protocol.rs").read_text(encoding="utf-8")
    version = re.search(r"pub const VERSION: u16 = (\d+);", protocol)
    targets = read_json(isolated / "targets.json")
    if not version or int(version[1]) != pin["protocol"] or set(targets.values()) != set(pin["arches"]):
        raise ValueError("GPU pin incompatible with TaleChime SDK protocol or routing")


def build_run(records):
    runs = {entry["run"] for entry in records}
    if len(runs) != 1:
        raise ValueError("Mixed GPU build runs")
    return runs.pop()


def filenames(target, arch):
    suffix = {"windows-x86_64": ".exe", "linux-x86_64": ""}[target]
    return [f"talechime-{kind}-{arch}{suffix}" for kind in ("cuda", "cudnn")]


def verify(directory, target, arch, pin):
    names = filenames(target, arch)
    if (directory.is_symlink() or {p.name for p in directory.iterdir()} != {*names, "component.json", "licenses.zip"}
            or any(p.is_symlink() or not p.is_file() for p in directory.iterdir())):
        raise ValueError("Unexpected TaleChime GPU files")
    with zipfile.ZipFile(directory / "licenses.zip") as licenses:
        if not {"LICENSE", "SOURCE.md", "dependencies.json"}.issubset(licenses.namelist()):
            raise ValueError("Incomplete TaleChime license archive")
    info = read_json(directory / "component.json")
    if ((info["target"], info["arch"], info["commit"], info["protocol"]) !=
            (target, arch, pin["commit"], pin["protocol"])
            or not re.fullmatch("[0-9]+", info["run"]) or not info["nvcc"]
            or any(not (directory / name).stat().st_size for name in names)
            or info["sha256"] != {name: digest(directory / name) for name in names}):
        raise ValueError("TaleChime GPU identity or digest mismatch")
    return info


def collect(target, root):
    pin = pins()
    if root.is_symlink() or {p.name for p in root.iterdir()} != set(pin["arches"]):
        raise ValueError("Incomplete GPU architecture set")
    records = [verify(root / arch, target, arch, pin) for arch in pin["arches"]]
    build_run(records)
    paths = [root / entry["arch"] / name for entry in records for name in entry["sha256"]]
    return paths, records


def unpack(archive, directory, target, arch, pin):
    names = filenames(target, arch)
    with zipfile.ZipFile(archive) as bundle:
        if sorted(bundle.namelist()) != sorted([*names, "component.json", "licenses.zip"]):
            raise ValueError("Unexpected TaleChime archive entries")
        directory.mkdir()
        for name in bundle.namelist():
            path = directory / name
            with bundle.open(name) as src, path.open("xb") as dst:
                shutil.copyfileobj(src, dst)
            if name in names:
                path.chmod(0o755)
    return verify(directory, target, arch, pin)


def fetch(target, root):
    pin = pins()
    tag = "gpu-" + pin["commit"]
    root.mkdir()
    def download(arch):
        filename = f"talechime-{target}-sm{arch}.zip"
        with tempfile.TemporaryDirectory() as temp:
            archive = Path(temp) / filename
            subprocess.run(["gh", "release", "download", tag, "--repo", REPO,
                            "--pattern", filename, "--dir", temp], check=True, timeout=600)
            subprocess.run(["gh", "attestation", "verify", str(archive), "--repo", REPO,
                            "--signer-workflow", WORKFLOW, "--source-digest", pin["commit"],
                            "--source-ref", "refs/heads/main"], check=True, timeout=120)
            return unpack(archive, root / arch, target, arch, pin)
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(pin["arches"])) as pool:
        records = list(pool.map(download, pin["arches"]))
    print(f"Verified {REPO} {tag} {target} from run {build_run(records)}")


if __name__ == "__main__":
    command, platform = sys.argv[1:]
    if command != "fetch" or platform not in ("windows-x86_64", "linux-x86_64"):
        raise SystemExit("Expected fetch windows-x86_64 or fetch linux-x86_64")
    fetch(platform, ROOT / "gpu")
