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


def filenames(target, arch):
    suffix = {"windows-x86_64": ".exe", "linux-x86_64": ""}[target]
    return [f"talechime-{kind}-{arch}{suffix}" for kind in ("cuda", "cudnn")]


def verify(directory, target, arch, pin):
    names = filenames(target, arch)
    if (directory.is_symlink() or {p.name for p in directory.iterdir()} != {*names, "component.json"}
            or any(p.is_symlink() or not p.is_file() for p in directory.iterdir())):
        raise ValueError("Unexpected TaleChime GPU files")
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
    if len({entry["run"] for entry in records}) != 1:
        raise ValueError("Mixed GPU build runs")
    paths = [root / entry["arch"] / name for entry in records for name in entry["sha256"]]
    return paths, records


def unpack(archive, directory, target, arch, pin):
    names = filenames(target, arch)
    with zipfile.ZipFile(archive) as bundle:
        if sorted(bundle.namelist()) != sorted([*names, "component.json"]):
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
    if len({entry["run"] for entry in records}) != 1:
        raise ValueError("Mixed GPU build runs")
    print(f"Verified {REPO} {tag} {target} from run {records[0]['run']}")


if __name__ == "__main__":
    command, platform = sys.argv[1:]
    if command != "fetch" or platform not in ("windows-x86_64", "linux-x86_64"):
        raise SystemExit("Expected fetch windows-x86_64 or fetch linux-x86_64")
    fetch(platform, ROOT / "gpu")
