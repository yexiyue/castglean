"""Local SenseVoice triage of fixed public scripts. No upload, approval or model download."""
import argparse
from difflib import SequenceMatcher
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
import unicodedata

import baseline
from chapters import CHAPTERS
from paired import CLONES, SCRIPTS, digest, require, verified, write
from pilot import ENGINES, revision
from trial import checked_case

MODEL = "SenseVoiceSmall-int8"


def normal(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text)
                   if c.isalnum()).casefold()


def differences(expected, actual, reference=None):
    before, after = normal(expected), normal(actual)
    matcher = SequenceMatcher(None, before, after, autojunk=False)
    edits = [{"op": op, "start": i, "expected": before[i:j], "actual": after[a:b]}
             for op, i, j, a, b in matcher.get_opcodes() if op != "equal"]
    flags = []
    if not after:
        flags.append("识别为空")
    if any(e["op"] == "delete" for e in edits):
        flags.append("疑似漏读")
    if any(e["op"] == "insert" for e in edits):
        flags.append("疑似增读")
    if any(e["op"] == "replace" for e in edits):
        flags.append("字词有差异")
    if expected == SCRIPTS["numbers"] and not all(t in after for t in ("七点四十五分", "三号")):
        flags.append("复核时间和车次")
    if reference:
        original = normal(reference)
        if any(original[i:i+4] not in before and original[i:i+4] in after
               for i in range(len(original)-3)):
            flags.append("疑似串读参考")
    return dict(edits=edits, flags=flags)


def clips(root, result, host, *, host_only=False):
    require(not host_only or host is not None, "请指定工程试验目录")
    primary = result["engine"] == "qwen"
    require(primary or host is None, "工程试验只适用于 Qwen Base")
    folder = root/CLONES[result["engine"]][2]

    def clip(name, path, text, sha256, reference):
        require(path.is_file() and digest(path.read_bytes()) == sha256, f"{name} 摘要不一致")
        return dict(id=name, file=str(path), text=text, sha256=sha256), reference

    for item in ([] if host_only else result["items"]):
        key = item["key"]
        require("rejected" not in item, "参考未通过技术检查")
        # The second clone run shares the exact same reference WAVs and transcripts.
        if primary:
            yield clip(key, folder/(key+".wav"), item["text"], item["reference"]["sha256"], None)
        for kind, text in SCRIPTS.items():
            name = key+"-"+kind
            require("rejected" not in item["probes"][kind], "克隆未通过技术检查")
            yield clip(name, folder/(name+".wav"), text,
                       item["probes"][kind]["sha256"], item["text"])
    if host is None:
        return
    catalog = {i["key"]: i for i in result["items"]}
    take = None
    for engine in ENGINES:
        case = host/engine
        data = checked_case(root, result, case, engine)
        require(take is None or take == data["take"], "工程轮次不匹配")
        take = data["take"]
        transcripts = {}
        for code in ("N1", "N2", "D1", "D2"):
            preview = data["previews"][code]
            item = catalog[f'{engine}-{code}-{data["take"]}']
            require(preview["key"] == item["key"]
                    and preview["referenceSha256"] == item["reference"]["sha256"],
                    "工程参考不匹配")
            transcripts[code] = item["text"]
            yield clip(f"{engine}-preview-{code}", case/"recordings"/f"preview-{code}.wav",
                       SCRIPTS["short"], preview["sha256"], item["text"])
        for c, chapter in enumerate(CHAPTERS):
            for i, (code, text) in enumerate(chapter):
                part = data["chapters"][c]["units"][i]
                require((code, text) == (part["code"], part["text"]), "工程顺序或脚本变化")
                name = f"c{c+1}-{i}-{code}"
                yield clip(f"{engine}-{name}", case/"recordings"/(name+".wav"), text,
                           part["sha256"], transcripts[code])


def validate(batch, raw, pin):
    require(raw["kind"] == "auxiliary_single_recognizer_readback"
            and (raw["model"], raw["revision"]) == (MODEL, pin)
            and raw["dual_model_qualification"] is False
            and raw["listening_acceptance"] == "pending", "回读版本或状态不匹配")
    for (source, reference), row in zip(batch, raw["rows"], strict=True):
        require(all(row[k] == source[k] for k in ("id", "file", "sha256"))
                and row["expected"] == source["text"] and isinstance(row["transcribed"], str),
                "回读记录与样本不一致")
        yield {**{k: row[k] for k in ("id", "sha256", "expected", "transcribed")},
               **differences(row["expected"], row["transcribed"], reference)}


def preset_clips(root):
    result = baseline.verified(root)
    for engine, model in result["models"].items():
        for kind, script in baseline.TEXTS.items():
            path = root/engine/(kind+".wav")
            yield dict(id=engine+"-"+kind, file=str(path), text=script,
                       sha256=model["clips"][kind]["sha256"]), None


def run(root, host, executable, output, *, host_only=False, clone="qwen", presets=False):
    require(not output.exists(), "输出已存在")
    if presets:
        require(not host_only and not host and clone == "qwen", "预置与克隆请分开回读")
        samples = list(preset_clips(root))
    else:
        samples = list(clips(root, verified(root, clone), host, host_only=host_only))
    pin = revision("asr/sensevoice.json")
    cache = Path(os.environ.get("CASTGLEAN_HUB_CACHE", Path.home()/".cache/huggingface/hub"))
    require(len({s["id"] for s, _ in samples}) == len(samples), "回读编号重复")
    rows = []
    start = time.monotonic()
    with tempfile.TemporaryDirectory() as folder:
        for i in range(0, len(samples), 16):
            batch = samples[i:i+16]
            source, target = Path(folder)/f"{i}.json", Path(folder)/f"{i}-readback.json"
            write(source, [s for s, _ in batch])
            subprocess.run([executable, cache, source, target], check=True,
                           env={**os.environ, "HF_HUB_OFFLINE": "1"})
            rows.extend(validate(batch, json.loads(target.read_text(encoding="utf8")), pin))
            print(f"{len(rows)} / {len(samples)}", flush=True)
    elapsed = time.monotonic()-start
    write(output, dict(version=1, model=MODEL, revision=pin, seconds=elapsed,
                       hostOnly=host_only, clone=None if presets else clone, presets=presets,
                       language="zh", itn=False, listeningAcceptance="pending", rows=rows))
    print(f'{sum(bool(r["flags"]) for r in rows)} 条需复核 · {elapsed:.2f} 秒')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--host", type=Path)
    parser.add_argument("--host-only", action="store_true", help="只识别新增的工程试听和章节")
    parser.add_argument("--reader", type=Path)
    parser.add_argument("--clone", choices=CLONES, default="qwen")
    parser.add_argument("--presets", action="store_true")
    args = parser.parse_args()
    reader = args.reader or args.root/"asr-build/debug/examples/sensevoice_aux_readback"
    run(args.root.resolve(), args.host.resolve() if args.host else None, reader.resolve(), args.output,
        host_only=args.host_only, clone=args.clone, presets=args.presets)
