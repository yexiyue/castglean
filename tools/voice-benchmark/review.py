"""Create a private, offline listening sheet from the benchmark output."""
import base64
import hashlib
import json
import random
import sys
from pathlib import Path


def clip(path, text):
    raw = path.read_bytes()
    return dict(text=text, digest=hashlib.sha256(raw).hexdigest(),
                audio=base64.b64encode(raw).decode("ascii"))


def sheet(root):
    data = []
    key = {}
    rng = random.SystemRandom()
    models = ["qwen", "moss", "kokoro", "voxcpm"]
    rng.shuffle(models)
    for i, model in enumerate(models, 1):
        label = f"基准 {i}"
        key[label] = model
        data.append(dict(label=label, clips=[clip(root / f"base-{model}.wav", "雨停了，林舟推开窗。")]))
    references = (root / "clones/references.tsv").read_text().splitlines()
    rng.shuffle(references)
    matrix = [line.split("|") for line in (root / "clones/clones.txt").read_text().splitlines()]
    candidates = [line.split("|") for line in (root / "voices/candidates.txt").read_text().splitlines()]
    if len(references) != 4:
        raise ValueError("expected four references")
    for i, ref in enumerate(references, 1):
        voice, text = ref.split("\t")
        label = f"{'旁白' if voice.startswith('N') else '对白'} {i}"
        key[label] = voice
        variants = [name for name, _, _, _ in candidates if name.startswith(voice + "-")]
        rng.shuffle(variants)
        clips = [clip(root / f"clones/{voice}.wav", "参考 · " + text)]
        clips.extend(clip(root / f"clones/{name}.wav", script)
                     for name, code, script, _ in matrix if code == voice)
        if len(clips) != 5 or len(variants) != 3:
            raise ValueError("incomplete comparisons")
        for j, name in enumerate(variants, 1):
            key[f"{label}-{j}"] = name
            clips.append(clip(root / f"voices/{name}.wav", f"备选 {j} · {text}"))
        data.append(dict(label=label, clips=clips))
    return data, key


if __name__ == "__main__":
    root = Path(sys.argv[1])
    rows, lookup = sheet(root)
    output = Path(sys.argv[2])
    output.mkdir(parents=True, exist_ok=False)
    html = Path(__file__).with_name("review.html").read_text()
    payload = json.dumps(rows, ensure_ascii=False).replace("<", "\\u003c")
    (output / "index.html").write_text(html.replace("/*CLIPS*/", payload))
    (output / "key.json").write_text(json.dumps(lookup, ensure_ascii=False, indent=2))
    manifest = [dict(label=row["label"], clips=[c["digest"] for c in row["clips"]])
                for row in rows]
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
