"""Resolve one complete, frozen selection into private records and real v3 rehearsal packages."""
import argparse
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

from audition import choices, locked_manifest
from draft import sheet, transfer
from inspection import STATUS, classify, read
from inventory import collect
from paired import digest, require, write
from production import validate_selection, validate_profile
import selection

PREVIEW = "long"


def design(take, key):
    item, = [i for i in take["reference"].run["items"] if i["key"] == key]
    return item


def selected_record(slot, key, takes):
    take = takes[key]
    original = design(take, key)
    candidates = [design(clips, name) for name, clips in takes.items()]
    record = sheet(slot, original, candidates, take["reference"].run,
                   take["voxcpm-short"].run, preview=PREVIEW)
    # The slot is stable across editions. A changed recording never inherits its predecessor's asset.
    record.update(selected=key, asset=f'cg-{slot}-{record["referenceSha256"][:16]}')
    for candidate in record["candidates"]:
        candidate["decision"] = "本轮入选" if candidate["id"] == key else "本轮未选"
    record["trial"]["pending"] = ["rights", "release"]
    record["trial"]["readback"] = {kind: clip.row for kind, clip in take.items()}
    validate_selection(record)
    validate_profile(record)
    return record


def prepare(pilot, production, report, output):
    require(not output.exists() and not output.is_symlink(), "请指定新的私有输出目录")
    catalog = collect(pilot, production)
    layout, blind, _ = locked_manifest(catalog, production / "selection-key.json")
    ballot = read(report)
    picked = choices(blind, layout, ballot)
    ids = [slot for slot, key in picked.items() if key]
    selection.check_order("selected", ids)
    with TemporaryDirectory(dir=output.parent) as directory:
        root = Path(directory)
        records = root / "records"
        records.mkdir(mode=0o700)
        voices, findings = [], []
        counts = Counter()
        for slot in ids:
            key = picked[slot]
            clips = catalog[slot][key]
            voice = selected_record(slot, key, catalog[slot])
            for kind, clip in clips.items():
                level = classify(clip.row)
                counts[STATUS[level]] += 1
                if level == 0:
                    findings.append(dict(slot=slot, kind=kind, **clip.row))
            for kind, suffix in (("reference", ".wav"), ("qwen-"+PREVIEW, ".preview.wav")):
                data = clips[kind].path.read_bytes()
                require(digest(data) == clips[kind].info["sha256"], f"{slot} 的录音已变化")
                (records / (slot+suffix)).write_bytes(data)
            write(records / (slot+".json"), voice)
            voices.append(voice)
        frozen = dict(version=1, batch=blind["batch"], voices=[selection.entry(v) for v in voices])
        selection.validate(frozen)
        path = root / "selection.json"
        write(path, frozen)
        pin = digest(path.read_bytes())
        packages = list(transfer(root / "packages", records, voices))
        write(root / "rehearsal.json", dict(version=1, selectionSha256=pin, packages=packages))
        write(root / "private.json", dict(ballot=ballot, selected=picked, screening=counts,
                                          findings=findings, releaseApproval="pending"))
        root.rename(output)
    return pin, counts


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("pilot", "production", "ballot", "output"):
        parser.add_argument(arg, type=Path)
    args = parser.parse_args()
    sha, counts = prepare(args.pilot.resolve(), args.production.resolve(),
                          args.ballot.resolve(), args.output.absolute())
    print("冻结名单", sha, dict(counts))
