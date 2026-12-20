"""Reconcile the pilot, additional designs and readbacks before blind selection."""
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

from batch import ROSTER, check_roster
from inspection import STATUS, checked_rows, classify, read
from paired import CLONES, SCRIPTS, require, verified
from pilot import ENGINES, GROUPS, requests
from production import PLAN
from readback import clips


@dataclass(frozen=True)
class Clip:
    path: Path
    info: dict
    row: dict
    # Shared by all clips from a verified run. Never serialized to the listener.
    run: dict | None = None


def recordings(folder, clone, host=None):
    result = verified(folder, clone)
    report = read(folder/("readback.json" if clone == "qwen" else f"readback-{clone}.json"))
    require(report.get("clone", "qwen") == clone and not report.get("hostOnly", False),
            "回读和克隆组合不一致")
    checked = checked_rows(clips(folder, result, host), report)
    # The original four-voice experiment includes extra host trials. Verify the
    # whole report, but use only the planned reference and common-script rows.
    rows = {row["id"]: (row, path) for row, path in checked}
    references, takes = {}, {}
    for item in result["items"]:
        key = item["key"]
        references[key] = {k: v for k, v in item.items() if k != "probes"}
        parts = {}
        if clone == "qwen":
            row, path = rows.pop(key)
            parts["reference"] = Clip(path, item["reference"], row, result)
        for kind, info in item["probes"].items():
            row, path = rows.pop(f"{key}-{kind}")
            parts[f"{clone}-{kind}"] = Clip(path, info, row, result)
        takes[key] = parts
    require(host or not rows, "回读范围超出制作表")
    return references, takes


def sources(pilot, root):
    yield pilot, requests(), pilot/"host-process-a"
    yield pilot/"reserve", requests(reserve="D1"), None
    for group in GROUPS:
        yield root/group, requests(group=group), None


def collect(pilot, root):
    check_roster()
    catalog = {key: {} for key in PLAN}
    codes = {voice["code"]: key for key, voice in ROSTER.items()}
    hashes = set()
    for folder, planned, host in sources(pilot, root):
        print("校验", folder.name, flush=True)
        expected = {f"{engine}-{line.split('|')[0]}" for line in planned for engine in ENGINES}
        reference, merged = recordings(folder, "qwen", host)
        other, probes = recordings(folder, "voxcpm")
        require(reference == other and set(reference) == expected, "位置、稿件或参考录音不匹配")
        for key, item in reference.items():
            slot = codes[item["take"].split("-")[0]]
            sha = item["reference"]["sha256"]
            require(sha not in hashes and key not in catalog[slot], "重复的参考录音")
            hashes.add(sha)
            catalog[slot][key] = merged[key] | probes[key]
    for slot, takes in catalog.items():
        require(len(takes) >= 3, f"{slot} 可用候选不足")
        for files in takes.values():
            require(set(files) == {"reference"} | {f"{c}-{k}" for c in CLONES for k in SCRIPTS},
                    "同稿克隆对照不完整")
    return catalog


def screening(catalog):
    """Private findings only. Never pass the ASR transcripts to the listener."""
    counts, findings = Counter(), []
    for slot, takes in catalog.items():
        for key, files in takes.items():
            for kind, clip in files.items():
                level = classify(clip.row)
                counts[STATUS[level]] += 1
                if level == 0:
                    findings.append(dict(slot=slot, key=key, kind=kind, **clip.row))
    return dict(version=1, slots=len(catalog), candidates=sum(map(len, catalog.values())),
                counts=dict(counts), findings=findings, listeningAcceptance="pending")
