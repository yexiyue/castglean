"""Resume a failed design from its first missing take after changing just that seed."""
import argparse
import shutil
import subprocess
from pathlib import Path

from paired import canonical, inference_rows, measure, require, write
from pilot import ENGINES, GROUPS, invoke, requests, revision


LIMITS = ("frame limit reached", "reference duration must be")


def check_prefix(folder, lines, script):
    rows = inference_rows(lines, [row.split("|")[0] for row in script])
    hashes = {}
    for row in script:
        name, seed, *_ = row.split("|")
        metric = measure(canonical((folder/(name+".wav")).read_bytes()), 15)
        _, ms, actual_seed = rows[name]
        require(actual_seed == seed and abs(ms - metric["ms"]) <= 1, "已有录音与推理记录不符")
        hashes[name] = metric["sha256"]
    return hashes


def failure(old, new, log):
    require(log and log[-1].startswith("Error:") and any(
        reason in log[-1] for reason in LIMITS),
        "只续做明确的未正常收尾或时长异常")
    pos = len(log)-1
    require(pos < len(old) == len(new) and old[:pos] == new[:pos] and old[pos+1:] == new[pos+1:],
            "不能同时改动其他候选")
    previous, updated = old[pos].split("|"), new[pos].split("|")
    require(len(previous) == len(updated) == 4 and previous[0] == updated[0]
            and previous[1] != updated[1] and previous[2:] == updated[2:], "仅允许更换失败种子")
    return pos, previous[0], previous[1]


def resume(root, bench_dir, group, engine):
    folder = root/group/engine
    require(not (folder/"run.json").exists(), "已完成的批次不能重写")
    old = (folder/"input.txt").read_text(encoding="utf8").splitlines()
    log = (folder/"inference.log").read_text(encoding="utf8").splitlines()
    script = list(requests(group=group))
    pos, name, seed = failure(old, script, log)
    retained = check_prefix(folder, log[:-1], script[:pos])
    require({p.stem for p in folder.glob("*.wav")} == set(retained), "请先核查额外录音")
    archive = root/group/"attempts"/f"{engine}-{name}-{seed}"
    archive.mkdir(mode=0o700, parents=True)
    for file in ("inference.log", "input.txt"):
        shutil.copyfile(folder/file, archive/file)
    write(archive/"retained.json", retained)
    work = archive/"replacement"
    work.mkdir(mode=0o700)
    error = None
    try:
        invoke(bench_dir, work, ["design", engine, "metal"], "\n".join(script[pos:])+"\n")
    except subprocess.CalledProcessError as exc:
        error = exc
    # Preserve the last good prefix if the engine rejected another take.
    suffix = (work/"inference.log").read_text(encoding="utf8").splitlines()
    if error and not (suffix and suffix[-1].startswith("Error:") and any(
            reason in suffix[-1] for reason in LIMITS)):
        raise error
    completed = suffix[:-1] if error else suffix
    require(error is not None or len(completed) == len(script)-pos, "补样数量不符")
    accepted = check_prefix(work, completed, script[pos:pos+len(completed)])
    for key in accepted:
        with (folder/(key+".wav")).open("xb") as f:
            f.write((work/(key+".wav")).read_bytes())
    log = log[:-1]+suffix
    (folder/"input.txt").write_text("\n".join(script)+"\n", encoding="utf8")
    (folder/"inference.log").write_text("\n".join(log)+"\n", encoding="utf8")
    if error:
        raise error
    check_prefix(folder, log, script)
    write(folder/"run.json", dict(engine=engine, group=group, device="metal",
          revision=revision(ENGINES[engine]), timing="sum-of-completed-inferences",
          seconds=sum(float(row.split()[1]) for row in log)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("group", choices=GROUPS)
    parser.add_argument("engine", choices=ENGINES)
    parser.add_argument("--bench-dir", required=True, type=Path)
    args = parser.parse_args()
    resume(args.root.resolve(), args.bench_dir.resolve(), args.group, args.engine)
