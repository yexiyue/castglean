"""Two-process Qwen clone smoke test with internal trial references, never release assets."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import wave

CHAPTERS = [
    [("N1", "雨停了，林舟走到渡口。"), ("D1", "末班船还没走吧？"),
     ("D2", "还早，离开船还有十分钟。"), ("N2", "广播里传来了报时声。")],
    [("N1", "第二天清晨，船靠了岸。"), ("D2", "你看，岸上有人在招手！"),
     ("D1", "我看见了，是来接我们的。"), ("N2", "两人提起行李，走下了舷梯。")],
]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def references(root):
    rows = (root / "references.tsv").read_text(encoding="utf-8").splitlines()
    texts = dict(row.split("\t", 1) for row in rows)
    if len(rows) != 4 or set(texts) != {"N1", "N2", "D1", "D2"} or not all(t.strip() for t in texts.values()):
        raise ValueError("需要四条完整且不同的参考身份")
    hashes = {key: digest(root / (key + ".wav")) for key in texts}
    if len(set(hashes.values())) != 4:
        raise ValueError("参考录音重复")
    return {**hashes, "transcripts": digest(root / "references.tsv")}


def run(source, target):
    source, target = source.resolve(), target.resolve()
    initial = references(source)
    target.mkdir(mode=0o700)
    for name in ["references.tsv", "N1.wav", "N2.wav", "D1.wav", "D2.wav"]:
        shutil.copyfile(source / name, target / name)
    records = []
    for number, chapter in enumerate(CHAPTERS, 1):
        if references(target) != initial:
            raise ValueError("参考身份变化")
        rows = [f"c{number}-{index}-{role}|{role}|{text}|" for index, (role, text) in enumerate(chapter, 1)]
        script = "\n".join(rows) + "\n"
        (target / f"chapter-{number}.txt").write_text(script, encoding="utf-8")
        start = time.monotonic()
        with (target / f"chapter-{number}.log").open("wb") as log:
            subprocess.run([source / "bench", "qwen", "1.7b-base", "metal"],
                           cwd=target, input=script.encode(), stdout=log, stderr=subprocess.STDOUT,
                           env={**os.environ, "HF_HUB_OFFLINE": "1"}, check=True)
        elapsed = time.monotonic() - start
        files = {}
        seconds = 0
        for row in rows:
            name = row.split("|")[0] + ".wav"
            with wave.open(str(target / name), "rb") as wav:
                frames = wav.getnframes()
                pcm = wav.readframes(frames)
                if not any(pcm) or len(pcm) != frames * wav.getnchannels() * wav.getsampwidth():
                    raise ValueError(name)
                seconds += frames / wav.getframerate()
            files[name] = digest(target / name)
        records.append(dict(elapsed=elapsed, seconds=seconds, files=files))
        if references(target) != initial or any(digest(target / name) != sha
                for record in records for name, sha in record["files"].items()):
            raise ValueError("参考或既有录音已变化")
        (target / "report.json").write_text(json.dumps(dict(references=initial, chapters=records),
                                                       indent=2) + "\n", encoding="utf-8")
        print(number, round(elapsed, 2), round(seconds, 2), flush=True)


if __name__ == "__main__":
    run(Path(sys.argv[1]), Path(sys.argv[2]))
