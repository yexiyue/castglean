"""Run the fixed four-model Mandarin comparison on macOS, with cached models only."""
import argparse
import array
import io
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import wave

from paired import SCRIPTS, SEED, digest, inference_rows, require, write
from pilot import ROLES

# Keep narrator presets separate from both the designed assets and the clone scores.
MODELS = {
    "qwen": ("1.7b-customvoice", "metal", "uncle_fu"),
    "voxcpm": ("2b-q8_0", "metal", "narrator"),
    "kokoro": ("1.1-zh-g2pw", "metal", "zm_009"),
    "moss": ("nano-candle", "cpu", "Weiguo"),
}
TEXTS = {"reference": ROLES["narrator-01"]["script"], **SCRIPTS}


def script(voice):
    return "".join(f"{name}|{voice}|{text}||{SEED}\n" for name, text in TEXTS.items())


def model_run(executable, target, engine):
    model, device, speaker = MODELS[engine]
    folder = target/engine
    folder.mkdir(mode=0o700)
    data = script(speaker).encode()
    (folder/"input.txt").write_bytes(data)
    with (folder/"inference.log").open("xb") as log:
        result = subprocess.run(["/usr/bin/time", "-l", executable, engine, model, device],
                                cwd=folder, input=data, stdout=log, stderr=subprocess.STDOUT,
                                env={**os.environ, "HF_HUB_OFFLINE": "1", "LC_ALL": "C"})
    meta = dict(backend=engine, model=model, device=device, voice=speaker,
                seed=SEED, status=result.returncode)
    write(folder/"run.json", meta)
    print(engine, "exit", result.returncode, flush=True)
    return result.returncode == 0


def run(executable, target):
    target.mkdir(mode=0o700)
    failures = [e for e in MODELS if not model_run(executable, target, e)]
    require(not failures, "以下模型未完成，请检查日志并保留失败记录 " + ", ".join(failures))
    write(target/"results.json", analyze(target))


def measure(raw):
    with wave.open(io.BytesIO(raw), "rb") as wav:
        channels, width, rate, frames, codec, _ = wav.getparams()
        require(channels in (1, 2) and width == 2 and 8000 <= rate <= 96000
                and codec == "NONE" and 0 < frames <= rate*45, "预置音频参数无效")
        data = wav.readframes(frames)
    samples = array.array("h", data)
    if sys.byteorder == "big":
        samples.byteswap()
    require(len(samples) == frames*channels and raw[44:] == data, "音频不完整或包含附加数据")
    peak = max(map(abs, samples))
    rms = math.sqrt(sum(x*x for x in samples)/len(samples))/32768
    require(0 < peak < 32767, "预置样本静音或削波")
    return dict(rate=rate, channels=channels, ms=round(frames*1000/rate), peak=peak,
                rmsDb=round(20*math.log10(rms), 2), sha256=digest(raw))


def analyze(root):
    results = {}
    for engine, (model, device, speaker) in MODELS.items():
        folder = root/engine
        meta = json.loads((folder/"run.json").read_text())
        require(meta == dict(backend=engine, model=model, device=device, voice=speaker,
                             seed=SEED, status=0) and (folder/"input.txt").read_text() == script(speaker),
                "预置型号、脚本或退出状态不匹配")
        lines = (folder/"inference.log").read_text().splitlines()
        revision, = [s.split()[1] for s in lines if s.startswith("revision ")]
        load, = [float(s.split()[1]) for s in lines if s.startswith("load ")]
        rss, = [int(s.split()[0]) for s in lines if s.endswith("maximum resident set size")]
        footprint, = [int(s.split()[0]) for s in lines if s.endswith("peak memory footprint")]
        require(revision.startswith("backend-owned-text-v2:") and math.isfinite(load)
                and load > 0 and rss > 0 and footprint > 0, "缺少修订、加载时间或内存记录")
        times = inference_rows(lines, list(TEXTS))
        clips = {}
        for kind in TEXTS:
            info = measure((folder/(kind+".wav")).read_bytes())
            elapsed, ms, peak = times[kind]
            require(abs(ms-info["ms"]) <= 1 and 0 < float(peak) < 1, "推理时长或峰值异常")
            clips[kind] = dict(**info, seconds=elapsed)
        results[engine] = dict(**meta, revision=revision, load=load, rssBytes=rss,
                               footprintBytes=footprint, clips=clips)
    require(len({clip["sha256"] for r in results.values() for clip in r["clips"].values()})
            == len(TEXTS)*len(MODELS), "声音样本重复")
    return dict(version=1, scripts=TEXTS, models=results)


def verified(root):
    data = json.loads((root/"results.json").read_text())
    require(data == analyze(root), "预置试样与运行记录不一致")
    return data


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    run(args.executable.resolve(), args.destination.resolve())
