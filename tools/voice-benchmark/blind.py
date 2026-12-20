"""Render a private offline A/B listening sheet and verify two independent exports."""
import argparse
import base64
import json
import random
from pathlib import Path

import baseline
from paired import CLONES, SCRIPTS, digest, require, verified, write
from pilot import ENGINES, ROLES, ROOT, requests

SIDES = ("A", "B")
KINDS = ("reference", *SCRIPTS)
FLAGS = {
    "transcript": "参考与文稿不符", "noise": "杂音或削波", "leak": "串读参考",
    "errors": "错读或漏读", "repeat": "重复", "drift": "音色漂移", "other": "其他问题",
}
METRICS = ("自然度", "身份稳定性", "角色适配")
PREFERENCES = {"A": "偏好 A", "B": "偏好 B", "tie": "听感相当", "neither": "均需返工"}


def takes_in(result):
    items = result["items"]
    reserve = items[0]["take"].split("-")[0] if len(items) == 2 else None
    takes = [row.split("|")[0] for row in requests(reserve)]
    require(takes and len(items) == len(takes)*2, "试听批次不完整")
    return takes


def new_layout(takes=None):
    # Counterbalance presentation and recognition sides independently per batch.
    takes = takes or [row.split("|")[0] for row in requests()]
    rng = random.SystemRandom()
    first = list(ENGINES) * ((len(takes)+1)//2)
    tests = list(SIDES) * ((len(takes)+1)//2)
    rng.shuffle(first)
    rng.shuffle(tests)
    return {take: {"first": engine, "test": test}
            for take, engine, test in zip(takes, first, tests)}


def manifest(result, layout):
    items = {row["key"]: row for row in result["items"]}
    takes = takes_in(result)
    roles = {r["code"]: r for r in ROLES.values()}
    require(set(layout) == set(takes) and len(items) == len(takes)*2, "配对清单不完整")
    groups, key = [], {}
    for take in takes:
        role = roles[take.split("-")[0]]
        order = layout[take]
        require(order["first"] in ENGINES and order["test"] in SIDES, "无效解盲记录")
        engines = sorted(ENGINES, key=lambda e: e != order["first"])
        key[take] = dict(zip(SIDES, (e + "-" + take for e in engines)))
        members = [items[key[take][side]] for side in SIDES]
        require(members[0]["seed"] == members[1]["seed"] and
                all(m["text"] == role["script"] and m["description"] == role["design"]
                    for m in members), "脚本、描述或种子不匹配")
        clips = {}
        for m, side in zip(members, SIDES):
            require("rejected" not in m and all("rejected" not in p for p in m["probes"].values()),
                    f"{take} 有未通过技术检查的样本，请重制后重新配对")
            files = {"reference": m["reference"], **m["probes"]}
            clips[side] = {k: {p: files[k][p] for p in ("sha256", "rmsDb", "ms")} for k in KINDS}
        groups.append(dict(take=take, role=role["name"], profile=role["design"],
                           scripts={"reference": role["script"], **SCRIPTS}, clips=clips,
                           x=clips[order["test"]]["numbers"]["sha256"]))
    return seal(groups), key


def seal(groups, **context):
    sheet = dict(version=1, groups=groups, metrics=METRICS, flags=FLAGS, preferences=PREFERENCES, **context)
    sheet["batch"] = digest(json.dumps(sheet, sort_keys=True).encode())
    return sheet


def preset_layout():
    rng = random.SystemRandom()
    order = list(baseline.MODELS)
    rng.shuffle(order)
    return dict(order=order, tests=rng.sample(SIDES, k=2))


def preset_manifest(result, layout):
    order, tests = layout["order"], layout["tests"]
    require(sorted(order) == sorted(baseline.MODELS) and sorted(tests) == sorted(SIDES),
            "预置对照分组不完整")
    groups, key = [], {}
    for index, test in enumerate(tests):
        take = f"control-{index+1}"
        key[take] = dict(zip(SIDES, order[index*2:index*2+2], strict=True))
        clips = {}
        for side, engine in key[take].items():
            files = result["models"][engine]["clips"]
            clips[side] = {kind: {p: files[kind][p] for p in ("sha256", "rmsDb", "ms")}
                           for kind in KINDS}
        groups.append(dict(take=take, role="中文听书", scripts=result["scripts"], clips=clips,
                           profile="同一旁白贯穿故事与对白。留意数字、人名、语速和跨句声音的一致性。",
                           x=clips[test]["numbers"]["sha256"]))
    return seal(groups, preset=True), key


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def listening_sheet(root, presets, *, create=False, clone="qwen"):
    require(not presets or clone == "qwen", "预置与克隆请分别评审")
    result = baseline.verified(root) if presets else verified(root, clone)
    filename = "blind.json" if clone == "qwen" else f"blind-{clone}.json"
    mapping = root / ("preset-blind.json" if presets else filename)
    if mapping.exists():
        layout = read(mapping)
    else:
        require(create, "缺少原批次的私有解盲文件")
        layout = preset_layout() if presets else new_layout(takes_in(result))
    sheet, key = (preset_manifest if presets else manifest)(result, layout)
    if not mapping.exists():
        write(mapping, layout)
    return sheet, key


def render(root, destination, presets=False, clone="qwen"):
    sheet, key = listening_sheet(root, presets, create=True, clone=clone)
    media = {}
    for row in sheet["groups"]:
        for side, samples in row["clips"].items():
            for kind, entry in samples.items():
                name = key[row["take"]][side]
                if presets:
                    path = root/name/(kind+".wav")
                else:
                    suffix = "" if kind == "reference" else "-" + kind
                    path = root/CLONES[clone][2]/(name+suffix+".wav")
                data = path.read_bytes()
                require(digest(data) == entry["sha256"], "试听文件已变化")
                media[entry["sha256"]] = base64.b64encode(data).decode("ascii")
    destination.mkdir(mode=0o700)
    template = (ROOT / "blind.html").read_text(encoding="utf8")
    payload = json.dumps({**sheet, "media": media}, ensure_ascii=False, separators=(",", ":"))
    (destination / "index.html").write_text(
        template.replace("/*SHEET*/", payload.replace("<", "\\u003c")), encoding="utf8")
    print(f'{len(sheet["groups"])} 组 · {len(media)} 份音频 · 批次 {sheet["batch"][:12]}')
    return sheet


def validate_export(sheet, report):
    require(type(report["version"]) is int and report["version"] == 1
            and report["batch"] == sheet["batch"], "听评批次不一致")
    name = report["reviewer"]
    require(isinstance(name, str) and 0 < len(name.strip()) <= 40, "需填写评审代号")
    reviews = report["reviews"]
    require(isinstance(reviews, list) and len(reviews) == len(sheet["groups"]), "缺少评审组")
    for group, row in zip(sheet["groups"], reviews):
        require(row["take"] == group["take"] and row["x"] == group["x"]
                and row["clips"] == group["clips"], "样本、顺序或摘要已变化")
        require(row["identity"] in (*SIDES, "unsure")
                and row["preference"] in PREFERENCES, "需要辨识记录与偏好")
        for side in SIDES:
            vote = row[side]
            scores, flags, note = vote["scores"], vote["flags"], vote["note"]
            require(isinstance(scores, list) and len(scores) == 3
                    and all(type(n) is int and 1 <= n <= 5 for n in scores), "评分缺失或无效")
            require(isinstance(flags, list) and all(f in FLAGS for f in flags)
                    and len(set(flags)) == len(flags) and vote["checked"] is True,
                    "请完成试听与问题核对")
            require(isinstance(note, str) and len(note) <= 1000 and (not flags or note.strip()),
                    "问题需注明句子和现象")


def compare(sheet, key, first, second):
    for report in first, second:
        validate_export(sheet, report)
    names = [report["reviewer"].strip() for report in (first, second)]
    require(names[0].casefold() != names[1].casefold(), "需要两名不同的评审")
    rows = []
    for group, a, b in zip(sheet["groups"], first["reviews"], second["reviews"]):
        take = group["take"]
        correct = next(s for s in SIDES if group["clips"][s]["numbers"]["sha256"] == group["x"])
        for side in SIDES:
            votes = [a[side], b[side]]
            means = [sum(pair)/2 for pair in zip(*(v["scores"] for v in votes))]
            issues = [m for m, score in zip(METRICS, means) if score < 4]
            issues += sorted({FLAGS[f] for v in votes for f in v["flags"]})
            if any(r["identity"] != correct for r in (a, b)):
                issues.append("同组辨识未通过")
            if any(r["preference"] == "neither" for r in (a, b)):
                issues.append("评审要求整组返工")
            rows.append(dict(key=key[take][side], means=means, issues=issues,
                             preferences=[r["preference"] for r in (a, b)], side=side,
                             ratings=[dict(reviewer=n, scores=v["scores"], note=v["note"])
                                      for n, v in zip(names, votes)]))
    return dict(version=1, batch=sheet["batch"], metrics=METRICS, candidates=rows)


def assessed(root, first, second, presets=False, clone="qwen"):
    sheet, key = listening_sheet(root, presets, clone=clone)
    return compare(sheet, key, read(first), read(second))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    page = commands.add_parser("page")
    page.add_argument("root", type=Path)
    page.add_argument("destination", type=Path)
    check = commands.add_parser("compare")
    check.add_argument("root", type=Path)
    check.add_argument("first", type=Path)
    check.add_argument("second", type=Path)
    for command in (page, check):
        scope = command.add_mutually_exclusive_group()
        scope.add_argument("--presets", action="store_true")
        scope.add_argument("--clone", choices=CLONES, default="qwen")
    args = parser.parse_args()
    try:
        if args.command == "page":
            render(args.root, args.destination, args.presets, args.clone)
        else:
            result = assessed(args.root, args.first, args.second, args.presets, args.clone)
            print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        parser.exit(1, f"无法生成听评材料 · {error}\n")
