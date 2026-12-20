"""Exercise two clean host projects on the same paired take; no approvals or publishing."""
import argparse
import array
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time
import wave

from chapters import CHAPTERS
from paired import digest, measure, require, verified, write
from pilot import ENGINES, ROLES, ROOT

TEST = "real_library_chapters_reopen_and_reuse"


def controls(root, result, designer, take, directory, *, create=True):
    if create:
        directory.mkdir(mode=0o700)

    def check_file(name, data):
        path = directory/name
        if create:
            with path.open("xb") as f:
                f.write(data)
        require(path.read_bytes() == data, "工程试验输入已变化")

    check_file("design.txt", (designer+"\n").encode())
    chosen = {}
    for role in ROLES.values():
        code = role["code"]
        key = f"{designer}-{code}-{take}"
        item, = [row for row in result["items"] if row["key"] == key]
        require(item["text"] == role["script"] and "rejected" not in item
                and all("rejected" not in p for p in item["probes"].values()), "对照未通过技术检查")
        data = (root/"comparisons"/(key+".wav")).read_bytes()
        require(measure(data, 15) == item["reference"], "参考已变化")
        check_file(code+".wav", data)
        chosen[code] = item
    check_file("references.tsv",
               "".join(f'{code}\t{i["text"]}\n' for code, i in chosen.items()).encode())
    return chosen


def join(parts):
    require(len(parts) == 4, "章节缺段")
    combined = io.BytesIO()
    with wave.open(combined, "wb") as wav:
        wav.setparams((1, 2, 24000, 0, "NONE", ""))
        for i, data in enumerate(parts):
            require(measure(data, 30, chapter=True)["rate"] == 24000, "章节采样率变化")
            if i:
                wav.writeframes(b"\0\0"*7200)
            wav.writeframes(data[44:])
    return combined.getvalue()


def preview_comparison(left, right):
    """The WAV writers use rounding vs truncation. Compare actual PCM, never a listening score."""
    if len(left) != len(right) or left[:44] != right[:44]:
        return None
    a = array.array("h", left[44:])
    b = array.array("h", right[44:])
    if sys.byteorder == "big":
        a.byteswap()
        b.byteswap()
    return max(abs(x-y) for x, y in zip(a, b))


def check_restart(log):
    milestones = [
        "four private v3 packages imported, replayed and byte-checked",
        "frozen shortlist and committed automatic route match for all four targets",
        "c1 preflight ", "four short previews using resolved clone references ",
        "c1 four library units adopted in ", "c2 preflight ",
        "c2 four library units adopted in ", "test result: ok. 1 passed",
        "offline restart preserved first chapter media ids and bytes",
        "test result: ok. 1 passed",
    ]
    for stage in milestones:
        _, found, log = log.partition(stage)
        require(found, f"工程试验缺少阶段记录 · {stage.strip()}")


def report(root, result, case, designer, take, elapsed, *, create=False):
    require(designer in ENGINES and take in ("a", "b", "c") and
            math.isfinite(elapsed) and elapsed > 0, "工程试验参数不匹配")
    check_restart((case/"host.log").read_text(encoding="utf8"))
    chosen = controls(root, result, designer, take, case/"inputs", create=False)
    output = case/"recordings"
    previews, chapters = {}, []
    for code, item in chosen.items():
        data = (output/f"preview-{code}.wav").read_bytes()
        bench = (root/"comparisons"/(item["key"]+"-short.wav")).read_bytes()
        require(digest(bench) == item["probes"]["short"]["sha256"], "基准试听已变化")
        previews[code] = dict(**measure(data, 30), key=item["key"],
                              referenceSha256=item["reference"]["sha256"],
                              maxPcmDelta=preview_comparison(bench, data))
    for n, roles in enumerate(CHAPTERS, 1):
        parts = [(output/f"c{n}-{i}-{code}.wav").read_bytes()
                 for i, (code, _) in enumerate(roles)]
        units = [dict(code=code, text=text, **measure(data, 30, chapter=True))
                 for (code, text), data in zip(roles, parts)]
        combined = join(parts)
        path = case/f"chapter-{n}.wav"
        if create:
            with path.open("xb") as f:
                f.write(combined)
        require(path.read_bytes() == combined, "连听文件与章节分段不符")
        chapters.append(dict(units=units, listening=measure(combined, 60)))
    return dict(designer=designer, take=take, engine=result["engine"],
                model=result["model"], revision=result["revision"], seed=result["seed"],
                seconds=elapsed, previews=previews, chapters=chapters, processRestart=True)


def checked_case(root, result, case, designer):
    summary = json.loads((case/"report.json").read_text(encoding="utf8"))
    expected = report(root, result, case, designer, summary["take"], summary["seconds"])
    require(summary == expected, "工程报告与实测记录不符")
    return expected


def run(root, destination, take, test_binary):
    result = verified(root)
    destination.mkdir(mode=0o700)
    for designer in ENGINES:
        case = destination/designer
        case.mkdir(mode=0o700)
        inputs = case/"inputs"
        output = case/"recordings"
        controls(root, result, designer, take, inputs)
        cmd = ([str(test_binary), TEST] if test_binary else
               ["cargo", "test", "--manifest-path", str(ROOT.parents[1]/"src-tauri/Cargo.toml"),
                "--lib", TEST, "--"])
        env = {**os.environ, "HF_HUB_OFFLINE": "1",
               "CASTGLEAN_TRIAL_REFS": str(inputs), "CASTGLEAN_TRIAL_OUTPUT": str(output)}
        env.setdefault("CASTGLEAN_HUB_CACHE", str(Path.home()/".cache/huggingface/hub"))
        start = time.monotonic()
        with (case/"host.log").open("xb") as log:
            subprocess.run([*cmd, "--ignored", "--nocapture"], env=env, check=True,
                           stdout=log, stderr=subprocess.STDOUT)
        elapsed = time.monotonic()-start
        write(case/"report.json", report(root, result, case, designer, take, elapsed, create=True))
        print(f"{designer}: {elapsed:.2f}s, 4 previews and 8 adopted units", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--take", choices=list("abc"), default="a")
    parser.add_argument("--test-binary", type=Path)
    args = parser.parse_args()
    run(args.root.resolve(), args.destination.resolve(), args.take,
        args.test_binary.resolve() if args.test_binary else None)
