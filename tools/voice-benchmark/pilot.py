"""Private paired design trials. The inputs are public scripts, never user recordings."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import time

ROOT = Path(__file__).resolve().parent
ROLES = json.loads((ROOT / "pilot.json").read_text(encoding="utf8"))
EXTRA = json.loads((ROOT / "roster.json").read_text(encoding="utf8"))
GROUPS = tuple(dict.fromkeys(key.rsplit("-", 1)[0] for key in EXTRA))
SEEDS = [4137, 6721, 8953]
ENGINES = {
    "qwen-voicedesign": "qwen/models/1.7b-voicedesign.json",
    "voxcpm": "voxcpm/resources.json",
}


def revision(resource):
    path = ROOT.parents[2] / "talechime/crates/talechime-backends/src" / resource
    revisions = {f["revision"] for f in json.loads(path.read_text(encoding="utf8"))}
    if len(revisions) != 1:
        raise ValueError("需要一个明确的模型修订")
    return revisions.pop()


def requests(reserve=None, group=None):
    if group is not None and group not in GROUPS:
        raise ValueError("未知的制作分组")
    for i, (key, role) in enumerate((ROLES | EXTRA).items()):
        if group is None and key not in ROLES:
            continue
        if group is not None and (key in ROLES or key.rsplit("-", 1)[0] != group):
            continue
        if reserve is not None and role["code"] != reserve:
            continue
        rounds = [("d", 9827)] if reserve is not None else zip("abc", role.get("seeds", SEEDS), strict=True)
        for take, seed in rounds:
            yield f'{role["code"]}-{take}|{seed+i*10000}|{role["script"]}|{role["design"]}'


def invoke(root, folder, args, script):
    with (folder / "input.txt").open("x", encoding="utf8") as f:
        f.write(script)
    start = time.monotonic()
    with (folder / "inference.log").open("xb") as log:
        subprocess.run([root / "bench", *args], cwd=folder, input=script.encode(),
                       stdout=log, stderr=subprocess.STDOUT, check=True,
                       env={**os.environ, "HF_HUB_OFFLINE": "1"})
    return time.monotonic() - start


def design(root, engine, reserve=None, *, group=None, bench_dir=None):
    script = "\n".join(requests(reserve, group))
    if not script:
        raise ValueError("没有符合条件的设计任务")
    folder = root / engine
    folder.mkdir(mode=0o700)
    meta = {"engine": engine, "revision": revision(ENGINES[engine]), "device": "metal"}
    if reserve:
        meta["reserve"] = reserve
    if group:
        meta["group"] = group
    meta["seconds"] = invoke(bench_dir or root, folder, ["design", engine, "metal"], script + "\n")
    (folder / "run.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("engine", choices=ENGINES)
    parser.add_argument("--group", choices=GROUPS)
    parser.add_argument("--bench-dir", type=Path)
    parser.add_argument("--reserve", choices=[r["code"] for r in (ROLES | EXTRA).values()])
    args = parser.parse_args()
    design(args.root.resolve(), args.engine, args.reserve, group=args.group,
           bench_dir=args.bench_dir.resolve() if args.bench_dir else None)
