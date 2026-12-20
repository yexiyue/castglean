"""Package a local anonymous selection round, verify it or compare two listeners."""
import argparse
import json
import random
import re
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from batch import ROSTER
from inspection import read
from inventory import collect, screening
from paired import CLONES, SCRIPTS, digest, require, write
from pilot import ROOT
from production import PLAN, slot_group
from readback_review import render as render_review

GROUPS = {"narrator": "旁白", "young-m": "青年男声", "young-f": "青年女声",
          "mature-m": "成熟男声", "mature-f": "成熟女声", "special": "特色角色"}
LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
KIND = "castglean_voice_preference"


def new_layout(catalog):
    rng = random.SystemRandom()
    # Balance the two default renderers across roles. Shuffle designs separately.
    leading = (list(CLONES) * len(catalog))[:len(catalog)]
    rng.shuffle(leading)
    return {slot: dict(keys=rng.sample(sorted(takes), k=len(takes)), first=first)
            for (slot, takes), first in zip(catalog.items(), leading, strict=True)}


def manifest(catalog, layout):
    require(set(layout) == set(catalog) == set(PLAN), "清单与制作表不符")
    roles, media, hashes = [], {}, []
    for index, (slot, goal) in enumerate(PLAN.items(), 1):
        voice, order, takes = ROSTER[slot], layout[slot], catalog[slot]
        keys, first = order["keys"], order["first"]
        require(sorted(keys) == sorted(takes) and 3 <= len(keys) <= len(LETTERS)
                and first in CLONES, "匿名位置映射不合法")
        renderers = sorted(CLONES, key=lambda k: k != first)
        tracks = ["reference"] + [f"{engine}-{k}" for engine in renderers for k in SCRIPTS]
        # Use the lowest RMS of each same-script comparison, never boost the source.
        levels = [min(takes[key][track].info["rmsDb"] for key in keys) for track in tracks]
        voices = []
        for label, key in zip(LETTERS, keys):
            files = []
            for i, track in enumerate(tracks):
                clip = takes[key][track]
                name = f"audio/{index:02}-{label}-{i}.wav"
                media[name] = clip
                hashes.append(clip.info["sha256"])
                gain = round(10**((levels[i] - clip.info["rmsDb"])/20), 5)
                files.append(dict(src=name, volume=gain, ms=clip.info["ms"]))
            voices.append(dict(label=label, files=files))
        roles.append(dict(group=GROUPS[slot_group(slot)], title=goal, voices=voices,
                          profile=f"{voice['age']}{voice['gender']}声 · {voice['pitch']}音 · {voice['timbre']}",
                          reference=voice["script"]))
    sheet = dict(version=1, roles=roles, scripts=list(SCRIPTS.values()))
    sheet["batch"] = digest(json.dumps([sheet, hashes], sort_keys=True).encode())
    return sheet, media


def page(sheet):
    template = (ROOT/"audition.html").read_text(encoding="utf8")
    script = (ROOT/"audition.js").read_text(encoding="utf8")
    styles = (ROOT/"audition.css").read_text(encoding="utf8")
    data = json.dumps(sheet, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return template.replace("/*STYLE*/", styles).replace("/*SCRIPT*/", script).replace(
        "/*SET*/", data).encode()


def check_files(folder, sheet, media):
    paths = list(folder.rglob("*"))
    require(not folder.is_symlink() and all(not p.is_symlink() for p in paths)
            and {p.relative_to(folder).as_posix() for p in paths}
            == {"audio", "index.html", *media}, "盲听目录缺文件或混入了额外内容")
    require((folder/"index.html").read_bytes() == page(sheet), "页面或批次已变化")
    for name, clip in media.items():
        require(digest((folder/name).read_bytes()) == clip.info["sha256"], "录音摘要不符")


def package(folder, sheet, media):
    require(not folder.exists(), "请选择新的盲听目录")
    with TemporaryDirectory(dir=folder.parent) as tmp:
        stage = Path(tmp)/"review"
        (stage/"audio").mkdir(parents=True, mode=0o700)
        (stage/"index.html").write_bytes(page(sheet))
        for name, clip in media.items():
            (stage/name).write_bytes(clip.path.read_bytes())
        check_files(stage, sheet, media)
        stage.rename(folder)


def archive(folder, target, sheet, media):
    check_files(folder, sheet, media)
    with ZipFile(target, "x", compression=ZIP_DEFLATED, compresslevel=3) as out:
        for name in ["index.html", *media]:
            # Avoid per-file creation time and original path as clues.
            item = ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100600 << 16
            out.writestr(item, (folder/name).read_bytes(), compress_type=ZIP_DEFLATED, compresslevel=3)
    check_archive(target, sheet, media)


def check_archive(target, sheet, media):
    with ZipFile(target) as z:
        require(not z.comment and all(i.date_time == (1980, 1, 1, 0, 0, 0)
                                      and not i.comment and not i.extra for i in z.infolist()),
                "压缩包包含未匿名的元信息")
        require(sorted(z.namelist()) == sorted(["index.html", *media])
                and z.read("index.html") == page(sheet), "压缩包内容与批次不符")
        for name, clip in media.items():
            require(digest(z.read(name)) == clip.info["sha256"], "压缩包录音已变化")


def validate(sheet, report, *, complete=False):
    require(isinstance(report, dict) and set(report) ==
            {"version", "kind", "batch", "reviewer", "cursor", "answers"}
            and type(report["version"]) is int and report["version"] == 1
            and report["kind"] == KIND and report["batch"] == sheet["batch"],
            "偏好文件格式或批次不符")
    name, answers = report["reviewer"], report["answers"]
    require(isinstance(name, str) and re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9_-]{1,24}", name)
            and isinstance(answers, list) and len(answers) == len(sheet["roles"])
            and type(report["cursor"]) is int and 0 <= report["cursor"] < len(answers),
            "代号、进度或位置无效")
    for i, (answer, role) in enumerate(zip(answers, sheet["roles"], strict=True), 1):
        allowed = [v["label"] for v in role["voices"]] + ["none"]
        if not complete:
            allowed += ["", "again"]
        require(isinstance(answer, dict) and set(answer) == {"choice", "note"}
                and answer["choice"] in allowed and isinstance(answer["note"], str)
                and len(answer["note"].encode("utf-16-le")) <= 480, f"第 {i} 声未完成或内容无效")


def choices(sheet, layout, report):
    """Resolve a complete ballot only against the layout bound to its batch."""
    validate(sheet, report, complete=True)
    return {
        slot: None if answer["choice"] == "none" else layout[slot]["keys"][LETTERS.index(answer["choice"])]
        for slot, answer in zip(PLAN, report["answers"], strict=True)
    }


def compare(sheet, layout, first, second):
    picks = [choices(sheet, layout, report) for report in (first, second)]
    names = [r["reviewer"] for r in (first, second)]
    require(names[0].casefold() != names[1].casefold(), "需要两个不同的代号")
    rows = []
    for slot, a, b in zip(PLAN, first["answers"], second["answers"], strict=True):
        rows.append(dict(slot=slot, selections=[dict(candidate=pick[slot], note=answer["note"])
                                                for pick, answer in zip(picks, (a, b), strict=True)],
                         agree=a["choice"] == b["choice"]))
    return dict(version=1, batch=sheet["batch"], reviewers=names, preferences=rows,
                listeningAcceptance="pending")


def locked_manifest(catalog, private):
    lock = read(private)
    sheet, media = manifest(catalog, lock["layout"])
    require(sheet["batch"] == lock["batch"] and screening(catalog) == lock["screening"],
            "批次或复验结果已变化，请单独建立新批次")
    return lock["layout"], sheet, media


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pilot", type=Path)
    parser.add_argument("production", type=Path)
    sub = parser.add_subparsers(required=True, dest="action")
    for action in ("build", "verify"):
        cmd = sub.add_parser(action)
        cmd.add_argument("folder", type=Path)
        cmd.add_argument("--zip", type=Path)
    sub.add_parser("review", help="制作端生成盲听后复核页，保存在私有制作目录")
    sub.add_parser("check").add_argument("report", type=Path)
    comparison = sub.add_parser("compare")
    comparison.add_argument("reports", nargs=2, type=Path)
    comparison.add_argument("output", type=Path)
    args = parser.parse_args()
    root = args.production.resolve()
    catalog = collect(args.pilot.resolve(), root)
    private = root/"selection-key.json"
    if args.action == "build" and not private.exists():
        layout = new_layout(catalog)
        sheet, media = manifest(catalog, layout)
        write(private, dict(layout=layout, batch=sheet["batch"], screening=screening(catalog)))
    else:
        layout, sheet, media = locked_manifest(catalog, private)
    if args.action in ("build", "verify"):
        folder = args.folder.resolve()
        require(not root.is_relative_to(folder) and not args.pilot.resolve().is_relative_to(folder),
                "制作档案不能放入盲听目录")
        if args.zip:
            require(not args.zip.resolve().is_relative_to(folder), "请把压缩包放在盲听目录外")
        if args.action == "build":
            package(folder, sheet, media)
            if args.zip:
                archive(folder, args.zip, sheet, media)
        else:
            check_files(folder, sheet, media)
            if args.zip:
                check_archive(args.zip, sheet, media)
    elif args.action == "review":
        page_data = render_review(catalog, sheet["batch"], root)
        with (root / "post-listening.html").open("x", encoding="utf8") as output:
            output.write(page_data)
    elif args.action == "check":
        validate(sheet, read(args.report))
    else:
        require(not args.output.exists(), "请选择新的复核记录文件")
        write(args.output, compare(sheet, layout, *(read(f) for f in args.reports)))
    print(len(catalog), "声", len(media), "条录音", sheet["batch"][:12], screening(catalog)["counts"])


if __name__ == "__main__":
    main()
