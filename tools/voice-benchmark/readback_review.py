"""Private post-listening review queue for the verified 32-voice production run."""

import json
import os
from pathlib import Path
from urllib.parse import quote

from inspection import KINDS, STATUS, SYNTHESIS, classify
from production import PLAN, require


def review_data(catalog, batch, directory):
    """Reference the source WAVs, never copy or modify the listener package."""
    rows = []
    for slot, voices in catalog.items():
        for key, tracks in voices.items():
            for track, clip in tracks.items():
                row = clip.row
                source = clip.path.resolve(strict=True)
                require(source.suffix.lower() == ".wav", "复听项不是 WAV")
                require(clip.info["sha256"] == row["sha256"], "回读与录音不匹配")
                engine, _, script = track.partition("-")
                rows.append(
                    dict(
                        slot=f"{slot} · {PLAN[slot]}",
                        key=key,
                        voice=SYNTHESIS[engine] if script else "参考原声",
                        script=KINDS[script] if script else "设计原稿",
                        level=STATUS[classify(row)],
                        expected=row["expected"],
                        actual=row["transcribed"],
                        edits=[
                            f"第 {e['start'] + 1} 字附近 · {e['expected'] or '∅'} → {e['actual'] or '∅'}"
                            for e in row["edits"]
                        ],
                        src=quote(os.path.relpath(source, directory.resolve())),
                    )
                )
    return dict(batch=batch, rows=rows, levels=STATUS, listeningAcceptance="pending")


def render(catalog, batch, directory):
    data = review_data(catalog, batch, directory)
    encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return Path(__file__).with_suffix(".html").read_text(encoding="utf8").replace("/*DATA*/", encoded)
