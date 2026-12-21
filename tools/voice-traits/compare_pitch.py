"""Reproduce the paired acoustic benchmark on verified official WAVs only."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import parselmouth
import pyworld
import soundfile as sf
from scipy.stats import spearmanr


def statistics(frequency):
    lo, median, hi = np.percentile(frequency[frequency > 0], [10, 50, 90])
    return round(median, 1), round(12 * np.log2(hi / lo), 1)


def measure(path, digest):
    wav = path.read_bytes()
    if hashlib.sha256(wav).hexdigest() != digest:
        raise ValueError(f"Audio mismatch: {path}")
    x, rate = sf.read(io.BytesIO(wav))
    sound = parselmouth.Sound(x, rate)
    values = []
    for method in (sound.to_pitch_ac, sound.to_pitch_cc):
        pitch = method(time_step=.01, pitch_floor=65, pitch_ceiling=500)
        values.extend(statistics(pitch.selected_array["frequency"]))
    f0, times = pyworld.dio(x, rate, f0_floor=65, f0_ceil=500, frame_period=10)
    values.extend(statistics(pyworld.stonemask(x, f0, times, rate)))
    return values


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("references", type=Path)
    parser.add_argument("previews", type=Path)
    args = parser.parse_args()
    manifest = Path(__file__).resolve().parents[2] / "src-tauri/src/voices/official/catalog.json"
    voices = json.loads(manifest.read_text(encoding="utf8"))["voices"]
    pairs = []
    for voice in voices:
        name = voice["id"] + ".wav"
        pairs.append((measure(args.references / name, voice["referenceSha256"]),
                      measure(args.previews / name, voice["files"]["preview"]["sha256"])))
    genders = np.array([v["gender"] for v in voices])
    print("method metric rho_male rho_female median_abs_change max_abs_change")
    for label, (ref, preview) in zip(
        ("AC Hz", "AC span", "CC Hz", "CC span", "WORLD Hz", "WORLD span"),
        np.array(pairs).T, strict=True
    ):
        ranks = [spearmanr(ref[genders == g], preview[genders == g]).statistic for g in ("男", "女")]
        delta = abs(ref - preview)
        print(label, *(round(r, 2) for r in ranks), round(np.median(delta), 2), round(max(delta), 2))


if __name__ == "__main__":
    main()
