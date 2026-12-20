"""Continue a failed paired clone run without regenerating accepted audio."""
import argparse
import json
import math
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from paired import CLONES, analyze, digest, freeze, inference_rows, measure, require, write
from pilot import GROUPS, invoke


def failed_probe(previous, planned, log):
    require(len(log) >= 3 and log[0].startswith("revision ") and log[1].startswith("load ")
            and log[-1].startswith("Error:") and "frame limit reached" in log[-1],
            "只续做有明确截断记录的未完成批次")
    pos = len(log) - 3
    require(pos < len(previous) == len(planned) and previous[:pos] == planned[:pos]
            and previous[pos + 1:] == planned[pos + 1:], "只能调整首个失败项")
    old, new = previous[pos].split("|"), planned[pos].split("|")
    require(len(old) == len(new) == 5 and old[:-1] == new[:-1]
            and old[-1].isdigit() and new[-1].isdigit() and new[-1] != old[-1],
            "请在配对清单中仅替换失败项的种子")
    return pos, old[0], old[-1]


def check_prefix(folder, log, script):
    keys = [line.split("|")[0] for line in script]
    times = inference_rows(log, keys)
    accepted = {}
    for key in keys:
        _, ms, peak = times[key]
        info = measure((folder/(key+".wav")).read_bytes(), 30)
        require(abs(info["ms"] - ms) <= 1 and 0 < float(peak) < 1, "已有对照与推理日志不符")
        accepted[key] = info["sha256"]
    return accepted


def resume(root, bench_dir, clone):
    model, _, name = CLONES[clone]
    old = root/name
    require(not (old/"results.json").exists(), "不可改动已完成的对照")
    previous = (old/"input.txt").read_text(encoding="utf8").splitlines()
    log = (old/"inference.log").read_text(encoding="utf8").splitlines()
    # Freeze independently and compare every reference before continuing.
    with TemporaryDirectory(dir=root) as tmp:
        preparation = Path(tmp)/"fresh"
        planned = freeze(root, preparation, clone).splitlines()
        pos, key, seed = failed_probe(previous, planned, log)
        accepted = check_prefix(old, log[2:-1], planned[:pos])
        for file in preparation.iterdir():
            require(file.read_bytes() == (old/file.name).read_bytes(), "原始参考或制作记录不同")
        expected = {p.stem for p in preparation.glob("*.wav")} | set(accepted)
        require({p.stem for p in old.glob("*.wav")} == expected, "未识别的额外录音")
        archive = root/"attempts"/f"{clone}-{key}-{seed}"
        archive.mkdir(parents=True, mode=0o700)
        write(archive/"retained.json", accepted)
        work = archive/"continuation"
        preparation.rename(work)
    failure = None
    try:
        invoke(bench_dir, work, [clone, model, "metal"], "\n".join(planned[pos:])+"\n")
    except subprocess.CalledProcessError as exc:
        failure = exc
    new = (work/"inference.log").read_text(encoding="utf8").splitlines()
    require(len(new) >= 3 and new[0] == log[0] and new[1].startswith("load "), "推理修订变化")
    if failure and not (new[-1].startswith("Error:") and "frame limit reached" in new[-1]):
        raise failure
    suffix = new[2:-1] if failure else new[2:]
    check_prefix(work, suffix, planned[pos:pos+len(suffix)])
    joined = log[:-1]+new[2:]
    stage = root/("."+name+"-resume")
    stage.mkdir(mode=0o700)
    for file in work.glob("*.wav"):
        shutil.copyfile(file, stage/file.name)
    for file in ("references.tsv", "references.json"):
        shutil.copyfile(work/file, stage/file)
    for item, sha in accepted.items():
        target = stage/(item+".wav")
        shutil.copyfile(old/target.name, target)
        require(digest(target.read_bytes()) == sha, "已通过录音变化")
    (stage/"input.txt").write_text("\n".join(planned)+"\n", encoding="utf8")
    (stage/"inference.log").write_text("\n".join(joined)+"\n", encoding="utf8")
    if not failure:
        result = analyze(stage, clone)
        seconds = sum(float(line.split()[1]) for line in joined[2:])
        write(stage/"results.json", dict(**result, seconds=seconds))
        write(archive/"timing.json", dict(metric="sum-of-completed-inferences", seconds=seconds))
    swap_batch(old, stage, archive)
    if failure:
        raise failure


def replace_rejected(root, bench_dir, clone):
    """Re-render only failed probes, retaining the prior batch for audit."""
    model, _, name = CLONES[clone]
    old = root / name
    saved = json.loads((old / "results.json").read_text(encoding="utf8"))
    duration = saved.pop("seconds")
    require(math.isfinite(duration) and duration > 0
            and saved == analyze(old, clone, prior_seeds=saved.get("seedOverrides", {})),
            "原始批次或记录已变化")
    rejected = {
        f"{item['key']}-{kind}"
        for item in saved["items"]
        for kind, info in item.get("probes", {}).items() if "rejected" in info
    }
    require(rejected, "没有被技术检查拒收的对照")
    previous = (old / "input.txt").read_text(encoding="utf8").splitlines()
    log = (old / "inference.log").read_text(encoding="utf8").splitlines()
    with TemporaryDirectory(dir=root) as tmp:
        stage = Path(tmp) / "prepared"
        lines = freeze(root, stage, clone).splitlines()
        changed = []
        for before, after in zip(previous, lines, strict=True):
            key = after.split("|")[0]
            if key in rejected:
                require(before != after and before.rsplit("|", 1)[0] == after.rsplit("|", 1)[0],
                        "拒收样本仅可更换种子")
                changed.append(after)
            else:
                require(before == after, "已验收对照的种子变化")
        require({line.split("|")[0] for line in changed} == rejected, "补样不完整")
        for file in stage.iterdir():
            require(file.read_bytes() == (old / file.name).read_bytes(), "参考不同")
        tag = digest(("\n".join(changed)+"\n").encode())[:12]
        archive = root / "attempts" / f"{clone}-retake-{tag}"
        archive.mkdir(parents=True, mode=0o700)
        work = archive / "replacement"
        stage.rename(work)
    invoke(bench_dir, work, [clone, model, "metal"], "\n".join(changed)+"\n")
    new = (work / "inference.log").read_text(encoding="utf8").splitlines()
    require(len(new) == len(changed)+2 and new[0] == log[0] and new[1].startswith("load "),
            "补样修订或条数不一致")
    check_prefix(work, new[2:], changed)
    changes = {line.split()[0]: line for line in new[2:]}
    joined = [changes.get(line.split()[0], line) for line in log]
    merged = root / ("."+name+"-retake")
    merged.mkdir(mode=0o700)
    for file in work.glob("*.wav"):
        shutil.copyfile(file, merged / file.name)
    for file in ("references.tsv", "references.json"):
        shutil.copyfile(work / file, merged / file)
    retained = {}
    for item in saved["items"]:
        for kind, probe in item.get("probes", {}).items():
            key = f"{item['key']}-{kind}"
            if key in rejected:
                continue
            file = merged / (key+".wav")
            shutil.copyfile(old / file.name, file)
            retained[key] = digest(file.read_bytes())
            require(retained[key] == probe["sha256"], "保留录音发生变化")
    (merged / "input.txt").write_text("\n".join(lines)+"\n", encoding="utf8")
    (merged / "inference.log").write_text("\n".join(joined)+"\n", encoding="utf8")
    result = analyze(merged, clone)
    seconds = sum(p["seconds"] for item in result["items"] for p in item.get("probes", {}).values())
    write(merged / "results.json", dict(**result, seconds=seconds))
    write(archive / "retained.json", retained)
    write(archive / "timing.json", dict(metric="sum-of-completed-inferences", seconds=seconds))
    swap_batch(old, merged, archive)


def swap_batch(old, stage, archive):
    old.rename(archive / "original")
    try:
        stage.rename(old)
    except OSError:
        (archive / "original").rename(old)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("group", choices=GROUPS)
    parser.add_argument("--clone", choices=CLONES, default="qwen")
    parser.add_argument("--bench-dir", required=True, type=Path)
    parser.add_argument("--rejected", action="store_true")
    args = parser.parse_args()
    recover = replace_rejected if args.rejected else resume
    recover(args.root.resolve()/args.group, args.bench_dir.resolve(), args.clone)
