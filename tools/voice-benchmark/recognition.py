"""Make a local, blinded same-gender lineup and reconcile two independent answers."""
import argparse
import base64
import json
from pathlib import Path
import random

from blind import read
from paired import CLONES, SCRIPTS, digest, require, verified, write
from pilot import ENGINES, ROOT

# Two roles of the same gender, each with two different design sources.
PAIRS = (("N1", "D1"), ("N2", "D2"))
ANCHOR = "numbers"
PROBES = ("short", "emotion")
LABELS = "ABCD"


def candidates(take, pair):
    return [f"{source}-{role}-{take}" for role in pair for source in ENGINES]


def new_order(take):
    rng = random.SystemRandom()
    order = []
    for clone in CLONES:
        for pair in PAIRS:
            names = candidates(take, pair)
            rng.shuffle(names)
            tests = [[name, probe] for name in names for probe in PROBES]
            rng.shuffle(tests)
            order.append(dict(clone=clone, names=names, tests=tests))
    rng.shuffle(order)
    return order


def arrange(take, order, results):
    required = {(c, tuple(sorted(candidates(take, pair)))) for c in CLONES for pair in PAIRS}
    require(len(order) == len(required) and
            {(g["clone"], tuple(sorted(g["names"]))) for g in order} == required,
            "混排需包含每个模型的两组独立四声对照")
    groups, key, files = [], [], {}
    for row in order:
        clone, names, tests = row["clone"], row["names"], row["tests"]
        require(sorted(tests) == sorted([n, p] for n in names for p in PROBES),
                "混排题目有重复或缺失")
        items = {m["key"]: m for m in results[clone]["items"]}

        def clip(name, kind):
            item = items[name]
            probe = item["probes"][kind]
            require("rejected" not in item and "rejected" not in probe, "样本未通过技术检查")
            sha = probe["sha256"]
            require(sha not in files, "混排音频重复")
            files[sha] = (clone, name, kind)
            return dict(id=sha, db=probe["rmsDb"])

        anchors = [clip(name, ANCHOR) for name in names]
        questions = [dict(**clip(name, kind), text=SCRIPTS[kind]) for name, kind in tests]
        groups.append(dict(anchors=anchors, questions=questions))
        key.append(dict(clone=clone, labels=dict(zip(LABELS, names, strict=True)),
                        answers=[LABELS[names.index(name)] for name, _ in tests]))
    sheet = dict(version=1, anchorText=SCRIPTS[ANCHOR], groups=groups)
    # Bind the results to both the recordings and the private order. Only the digest is public.
    sheet["batch"] = digest(json.dumps([sheet, key], sort_keys=True).encode())
    return sheet, key, files


def lineup(root, take, *, create=False):
    path = root / f"recognition-{take}.json"
    require(create or path.exists(), "缺少原始混排记录")
    order = read(path) if path.exists() else new_order(take)
    result = arrange(take, order, {clone: verified(root, clone) for clone in CLONES})
    if not path.exists():
        write(path, order)
    return result


def render(root, destination, take):
    sheet, _, files = lineup(root, take, create=True)
    media = {}
    for sha, (clone, name, kind) in files.items():
        wav = (root / CLONES[clone][2] / f"{name}-{kind}.wav").read_bytes()
        require(digest(wav) == sha, "混排音频已变化")
        media[sha] = base64.b64encode(wav).decode("ascii")
    destination.mkdir(mode=0o700)
    payload = json.dumps(dict(**sheet, media=media), ensure_ascii=False, separators=(",", ":"))
    template = (ROOT / "recognition.html").read_text(encoding="utf8")
    (destination / "index.html").write_text(
        template.replace("/*SHEET*/", payload.replace("<", "\\u003c")), encoding="utf8")
    print(f'{len(sheet["groups"])} 组 · {len(media)} 份音频 · 批次 {sheet["batch"][:12]}')
    return sheet


def validate(sheet, report):
    require(type(report["version"]) is int and report["version"] == 1
            and report["batch"] == sheet["batch"], "混排批次不一致")
    name = report["reviewer"]
    require(isinstance(name, str) and 0 < len(name.strip()) <= 40, "需填写评审代号")
    ids = [q["id"] for group in sheet["groups"] for q in group["questions"]]
    answers = report["answers"]
    require(isinstance(answers, list) and len(answers) == len(ids), "辨识回答缺失")
    for answer, sha in zip(answers, ids):
        require(answer["id"] == sha and answer["choice"] in (*LABELS, "unsure")
                and isinstance(answer["note"], str) and len(answer["note"]) <= 300,
                "回答未完成或样本已变化")
    return name.strip()


def compare(sheet, key, first, second):
    reports = (first, second)
    names = [validate(sheet, r) for r in reports]
    require(names[0].casefold() != names[1].casefold(), "需要两名不同的评审")
    rows = []
    for group, private in zip(sheet["groups"], key, strict=True):
        labels = private["labels"]
        for question, actual in zip(group["questions"], private["answers"], strict=True):
            votes = [r["answers"][len(rows)] for r in reports]
            rows.append(dict(clip=question["id"], clone=private["clone"], expected=labels[actual],
                             needsReview=any(v["choice"] != actual for v in votes),
                             responses=[dict(reviewer=n, identified=labels.get(v["choice"]),
                                             note=v["note"]) for n, v in zip(names, votes)]))
    return dict(version=1, batch=sheet["batch"], questions=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    page = commands.add_parser("page")
    check = commands.add_parser("compare")
    for command in (page, check):
        command.add_argument("root", type=Path)
        command.add_argument("--take", choices=("a", "b", "c"), default="c")
    page.add_argument("destination", type=Path)
    check.add_argument("first", type=Path)
    check.add_argument("second", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "page":
            render(args.root, args.destination, args.take)
        else:
            sheet, key, _ = lineup(args.root, args.take)
            result = compare(sheet, key, read(args.first), read(args.second))
            print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"无法核对混排辨声 · {error}\n")
