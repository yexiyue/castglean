"""Build the private reviewer folder, or reconcile its six pairs of exports."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import blind
import recognition
from paired import digest, require
from pilot import ROOT


def sections(root, models):
    yield "预置对照", models, dict(presets=True)
    yield "第一轮 · 四声对照", root, {}
    yield "第一轮 · 补样", root/"reserve", {}
    yield "第二轮 · 四声对照", root, dict(clone="voxcpm")
    yield "第二轮 · 补样", root/"reserve", dict(clone="voxcpm")
    yield "混排辨声", root, None


def clip_order(groups):
    # Do not put the A/B mapping or the answer key into the index.
    layout = [[g["take"], [[side, name, clip["sha256"]]
                            for side, row in sorted(g["clips"].items())
                            for name, clip in sorted(row.items())]] for g in groups]
    return digest(json.dumps(layout, ensure_ascii=False, separators=(",", ":")).encode())


def summary(title, sheet, mix):
    groups = sheet["groups"]
    if mix:
        ids = [q["id"] for group in groups for q in group["questions"]]
        clips = [clip for group in groups for clip in (*group["anchors"], *group["questions"])]
        seconds = None
    else:
        ids = [group["x"] for group in groups]
        clips = [clip for group in groups for side in group["clips"].values()
                 for clip in side.values()]
        seconds = sum(c["ms"] for c in clips) / 1000
    return dict(title=title, batch=sheet["batch"], mix=mix, ids=ids,
                clips=len(clips), seconds=seconds,
                order=None if mix else clip_order(groups),
                flags=[] if mix else list(sheet["flags"]))


def render(root, models, destination):
    require(not destination.exists(), "请使用新的听评目录")
    cards = []
    # Only the six anonymous pages and the index are allowed into this folder.
    with TemporaryDirectory(dir=destination.parent) as temporary:
        stage = Path(temporary)/"pages"
        stage.mkdir(mode=0o700)
        for i, (title, source, options) in enumerate(sections(root, models), 1):
            path = stage/str(i)
            if options is None:
                sheet = recognition.render(source, path, "c")
            else:
                sheet = blind.render(source, path, **options)
            cards.append(summary(title, sheet, options is None))
        require(len({card["batch"] for card in cards}) == len(cards), "批次重复")
        template = (ROOT/"listening_set.html").read_text(encoding="utf8")
        payload = json.dumps(cards, ensure_ascii=False, separators=(",", ":"))
        (stage/"index.html").write_text(
            template.replace("/*BATCHES*/", payload.replace("<", "\\u003c")), encoding="utf8")
        stage.rename(destination)


def batches(root, models):
    for _, source, options in sections(root, models):
        if options is None:
            sheet, key, _ = recognition.lineup(source, "c")
            yield sheet, key, recognition.compare, None
        else:
            sheet, key = blind.listening_sheet(source, presets=options.get("presets", False),
                                                clone=options.get("clone", "qwen"))
            yield sheet, key, blind.compare, None if "presets" in options else options.get("clone", "qwen")


def unpack(documents, count):
    if len(documents) == 2 * count:
        require(all("reports" not in record for record in documents), "请勿混用合并记录和分批文件")
        return documents
    require(len(documents) == 2, "需两份合并记录或十二份分批文件")
    reports = []
    for envelope in documents:
        require(set(envelope) == {"version", "kind", "reviewer", "reports"}
                and envelope["kind"] == "castglean_listening_set"
                and type(envelope["version"]) is int and envelope["version"] == 1,
                "合并记录格式不符")
        name = envelope["reviewer"]
        group = envelope["reports"]
        require(isinstance(name, str) and 0 < len(name.strip()) <= 40
                and isinstance(group, list) and len(group) == count
                and all(row["reviewer"].strip() == name.strip() for row in group)
                and len({row["batch"] for row in group}) == count,
                "每份合并记录需包含一位评审的全部批次")
        reports.extend(group)
    return reports


def assess(expected, reports):
    reports = unpack(reports, len(expected))
    require(len(reports) == 2*len(expected), "每个批次需要两份完整记录")
    pending = {sheet["batch"]: {} for sheet, _, _, _ in expected}
    require(len(pending) == len(expected), "重复的基准批次")
    reviewers = {}
    for report in reports:
        batch, name = report["batch"], report["reviewer"].strip()
        require(batch in pending, "包含其他批次")
        code = name.casefold()
        require(code and code not in pending[batch], "同一评审代号重复或为空")
        pending[batch][code] = report
        reviewers[code] = name
    require(len(reviewers) == 2 and all(len(pair) == 2 for pair in pending.values()),
            "六个批次需由同两名评审独立完成")
    results = []
    for sheet, key, compare, clone in expected:
        left, right = (pending[sheet["batch"]][name] for name in reviewers)
        # Each verifier checks the actual frozen data, not the progress counters in the browser.
        result = compare(sheet, key, left, right)
        if clone:
            result["clone"] = clone
        results.append(result)
    # A mistaken identity affects both the intended and the perceived voice.
    mixed = {}
    for result in results:
        for question in result.get("questions", []):
            if question["needsReview"]:
                names = {question["expected"], *(r["identified"] for r in question["responses"])}
                for name in names - {None}:
                    mixed.setdefault((question["clone"], name), []).append(question["clip"])
    for result in results:
        if "clone" in result:
            for row in result["candidates"]:
                issues = mixed.get((result["clone"], row["key"]))
                if issues:
                    row["issues"].append("混排辨声需复核")
                    row["confusions"] = issues
    return dict(version=1, reviewers=list(reviewers.values()), batches=results,
                kind="private_listening_review_only")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    page = commands.add_parser("page")
    compare = commands.add_parser("compare")
    for command in (page, compare):
        command.add_argument("root", type=Path)
        command.add_argument("models", type=Path)
    page.add_argument("destination", type=Path)
    compare.add_argument("reports", type=Path, nargs="+")
    args = parser.parse_args()
    try:
        if args.command == "page":
            render(args.root, args.models, args.destination)
        else:
            require(len(args.reports) in (2, 12), "需两份合并记录或十二份分批文件")
            limit = 6_000_000 if len(args.reports) == 2 else 1_000_000
            require(all(p.stat().st_size <= limit for p in args.reports), "输入记录过大")
            result = assess(list(batches(args.root, args.models)), [blind.read(p) for p in args.reports])
            print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"听评工作单核验失败 · {error}\n")
