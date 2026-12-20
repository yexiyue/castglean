"""Freeze paired designs and run the same fixed clone trials for both sources."""
import argparse
import array
import io
import json
import math
from pathlib import Path
import struct
import sys
import wave

from pilot import ENGINES, ROOT, invoke, requests, revision

sys.path.insert(0, str(ROOT.parent / "official-voices"))
from production import audio, digest, pcm16, require  # noqa: E402

SCRIPTS = {
    "short": "车到了，我们走吧。",
    "numbers": "林舟在七点四十五分登上了三号列车。",
    "long": "窗外的雨逐渐停了，广场上挤满了刚刚下班的人。他把手里的信收进口袋，沿着河堤慢慢向前走。",
    "emotion": "你怎么来了？她低声问。别怕，大家都在等你。",
}
BASE = "1.7b-base"
SEED = 3279
# Only the affected probe changes after a recorded frame-limit rejection.
# Both renderers use the same replacement seed for that reference and script.
PROBE_SEEDS = {"qwen-voicedesign-M1-a-emotion": 3280}
# A rejection found after its partner is complete must not change the
# accepted rendering. Record the affected renderer explicitly.
CLONE_PROBE_SEEDS = {
    "voxcpm": {"voxcpm-M5-b-short": 3280, "voxcpm-Y5-c-short": 3280, "voxcpm-F2-a-short": 3280},
}
CLONES = {
    "qwen": (BASE, "qwen/models/1.7b-base.json", "comparisons"),
    "voxcpm": ("2b-q8_0", "voxcpm/resources.json", "comparisons-voxcpm"),
}


def canonical(raw):
    """Accept PCM16 or hound's mono float32 WAV, without trimming or normalizing."""
    require(44 <= len(raw) <= 12 << 20, "参考大小")
    if raw[20:22] == b"\x01\x00":
        audio(raw, 15)
        return raw
    # WAVE_FORMAT_EXTENSIBLE, IEEE float subformat, one 32-bit channel.
    require(len(raw) >= 68, "参考头")
    rate = struct.unpack_from("<I", raw, 24)[0]
    require(raw[:68] == (b"RIFF" + struct.pack("<I", len(raw)-8) + b"WAVEfmt " +
                         struct.pack("<IHHIIHHHHI", 40, 65534, 1, rate, rate*4, 4, 32, 22, 32, 1) +
                         bytes.fromhex("0300000000001000800000aa00389b71") + b"data" +
                         struct.pack("<I", len(raw)-68)) and (len(raw)-68) % 4 == 0, "参考编码")
    samples = array.array("h")
    for value, in struct.iter_unpack("<f", raw[68:]):
        require(math.isfinite(value) and abs(value) < 1, "参考含非有限或满幅采样")
        samples.append(round(value * 32767))
    if sys.byteorder == "big":
        samples.byteswap()
    out = io.BytesIO()
    with wave.open(out, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes(samples.tobytes())
    result = out.getvalue()
    audio(result, 15)
    return result


def measure(data, limit, *, chapter=False):
    rate, ms = pcm16(data, limit, min_ms=1) if chapter else audio(data, limit)
    samples = array.array("h", data[44:])
    if sys.byteorder == "big":
        samples.byteswap()
    peak = max(map(abs, samples))
    rms = math.sqrt(sum(s*s for s in samples) / len(samples)) / 32768
    return dict(rate=rate, ms=round(ms), peak=peak, rmsDb=round(20*math.log10(rms), 2),
                sha256=digest(data))


def inference_rows(lines, names):
    rows = [line.split() for line in lines if line.split() and line.split()[0] in names]
    require([row[0] for row in rows] == names and len(set(names)) == len(names),
            "推理记录缺项、重复或顺序不一致")
    result = {}
    for row in rows:
        require(len(row) == 5, "推理记录不完整")
        name, elapsed, duration, rtf, value = row
        seconds, length, factor = map(float, (elapsed, duration, rtf))
        require(all(math.isfinite(v) and v > 0 for v in (seconds, length, factor))
                and math.isclose(seconds / length, factor, rel_tol=1e-6), "推理计时无效")
        result[name] = (seconds, round(length * 1000), value)
    return result


def reference_rows(root):
    planned = None
    for engine in ENGINES:
        path = root / engine
        meta = json.loads((path / "run.json").read_text(encoding="utf8"))
        require(meta["engine"] == engine and meta["revision"] == revision(ENGINES[engine])
                and meta["device"] == "metal", "设计引擎或修订不一致")
        lines = (path / "input.txt").read_text(encoding="utf8").splitlines()
        require(lines and lines == list(requests(meta.get("reserve"), meta.get("group")))
                and (planned is None or planned == lines), "设计参数已变化，请另建批次")
        planned = lines
        log = inference_rows((path / "inference.log").read_text(encoding="utf8").splitlines(),
                             [line.split("|")[0] for line in lines])
        for line in lines:
            take, seed, text, description = line.split("|")
            seconds, ms, actual_seed = log[take]
            require(seed == actual_seed, "设计种子不一致")
            raw = (path / (take + ".wav")).read_bytes()
            item = dict(key=engine + "-" + take, take=take, engine=engine, seed=int(seed),
                        revision=meta["revision"], text=text, description=description,
                        seconds=seconds, rawSha256=digest(raw))
            try:
                pcm = canonical(raw)
                item["reference"] = measure(pcm, 15)
            except ValueError as ex:
                yield {**item, "rejected": str(ex)}, None
                continue
            require(abs(item["reference"]["ms"] - ms) <= 1, "设计时长不一致")
            yield item, pcm


def write(path, data):
    with path.open("x", encoding="utf8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
        f.write("\n")


def probe_seeds(clone):
    return {**PROBE_SEEDS, **CLONE_PROBE_SEEDS.get(clone, {})}


def probe_line(key, kind, seeds):
    name = f"{key}-{kind}"
    return f"{name}|{key}|{SCRIPTS[kind]}||{seeds.get(name, SEED)}"


def freeze(root, folder, clone="qwen"):
    seeds = probe_seeds(clone)
    folder.mkdir(mode=0o700)
    items, refs, script = [], [], []
    for item, data in reference_rows(root):
        items.append(item)
        if data is None:
            continue
        key = item["key"]
        (folder / (key + ".wav")).write_bytes(data)
        refs.append(key + "\t" + item["text"])
        for kind in SCRIPTS:
            script.append(probe_line(key, kind, seeds))
    write(folder / "references.json", items)
    require(refs and len({i['reference']['sha256'] for i in items if 'reference' in i})
            == len(refs), "缺少可用样本或参考内容重复")
    (folder / "references.tsv").write_text("\n".join(refs) + "\n", encoding="utf8")
    return "\n".join(script) + "\n"


def analyze(folder, clone="qwen", *, prior_seeds=None):
    seeds = probe_seeds(clone) if prior_seeds is None else prior_seeds
    model, pin, _ = CLONES[clone]
    lines = (folder / "inference.log").read_text(encoding="utf8").splitlines()
    snapshots = [line.split()[1] for line in lines if line.startswith("revision ")]
    calibration = "-candle-v1" if clone == "voxcpm" else ""
    expected = f"backend-owned-text-v2:{revision(pin)}{calibration}:official-backend-text-v3"
    require(snapshots == [expected], "克隆修订不一致")
    items = json.loads((folder / "references.json").read_text(encoding="utf8"))
    require(items == [item for item, _ in reference_rows(folder.parent)], "设计记录或音频已变化")
    names = [i["key"] + "-" + kind for i in items if "reference" in i for kind in SCRIPTS]
    times = inference_rows(lines, names)
    script, refs = [], []
    for item in items:
        if "rejected" in item:
            continue
        key = item["key"]
        refs.append(key + "\t" + item["text"])
        require(measure((folder / (key+".wav")).read_bytes(), 15) == item["reference"], "参考被替换")
        item["probes"] = {}
        for kind in SCRIPTS:
            name = key + "-" + kind
            script.append(probe_line(key, kind, seeds))
            elapsed, ms, peak = times[name]
            data = (folder / (name+".wav")).read_bytes()
            try:
                info = measure(data, 30)
                require(0 < float(peak) < 1, "合成信号超出幅度范围")
            except ValueError as ex:
                item["probes"][kind] = dict(rejected=str(ex), sha256=digest(data), seconds=elapsed)
                continue
            require(abs(info["ms"] - ms) <= 1, "合成时长不一致")
            item["probes"][kind] = dict(**info, seconds=elapsed)
    require((folder / "input.txt").read_text(encoding="utf8").splitlines() == script
            and (folder / "references.tsv").read_text(encoding="utf8").splitlines() == refs,
            "合成文本或逐字稿已变化")
    results = dict(version=1, engine=clone, model=model, revision=snapshots[0],
                   device="metal", seed=SEED, scripts=SCRIPTS, items=items)
    overrides = {name: seeds[name] for name in names if name in seeds}
    if overrides:
        results["seedOverrides"] = overrides
    return results


def produce(root, bench_dir, clone="qwen"):
    model, _, directory = CLONES[clone]
    folder = root / directory
    script = freeze(root, folder, clone)
    runtime = invoke(bench_dir, folder, [clone, model, "metal"], script)
    results = analyze(folder, clone)
    write(folder / "results.json", {**results, "seconds": runtime})


def verified(root, clone="qwen"):
    folder = root / CLONES[clone][2]
    result = json.loads((folder / "results.json").read_text(encoding="utf8"))
    runtime = result.pop("seconds")
    require(math.isfinite(runtime) and runtime > 0 and result == analyze(folder, clone),
            "音频、文本或记录与冻结结果不一致")
    return {**result, "seconds": runtime}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--bench-dir", type=Path)
    parser.add_argument("--clone", choices=CLONES, default="qwen")
    args = parser.parse_args()
    produce(args.root.resolve(), (args.bench_dir or args.root).resolve(), args.clone)
