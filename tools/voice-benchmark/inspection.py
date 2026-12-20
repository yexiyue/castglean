"""Render the local post-listening readback report. No decisions or public output."""
import argparse
import base64
import html
import json
from pathlib import Path

from paired import digest, require, verified
from pilot import ENGINES, ROLES, ROOT, revision
from readback import MODEL, clips, differences, preset_clips

from screened import classify

LABELS = {"qwen-voicedesign": "Qwen VoiceDesign", "voxcpm": "VoxCPM"}
KINDS = {"short": "短对白", "numbers": "数字人名", "long": "长旁白", "emotion": "情绪转折"}
STATUS = ["重点复听", "仅同音字", "文稿一致"]
SYNTHESIS = {"qwen": "Qwen 1.7B Base", "voxcpm": "VoxCPM 2B Q8"}
PRESETS = {"qwen": "Qwen 1.7B CustomVoice", "voxcpm": "VoxCPM 2B Q8",
           "kokoro": "Kokoro 1.1", "moss": "MOSS Nano"}
PASSAGES = {"reference": "开场旁白", **KINDS}


def checked(root, report, host=None, *, presets=False):
    if presets:
        require(report.get("clone", "qwen") is None and not report.get("hostOnly") and not host,
                "预置回读不能包含工程或克隆记录")
        samples = preset_clips(root)
    else:
        clone = report.get("clone", "qwen")
        require(clone in SYNTHESIS, "未知的克隆引擎")
        samples = clips(root, verified(root, clone), host, host_only=report.get("hostOnly", False))
    yield from checked_rows(samples, report, presets=presets)


def checked_rows(samples, report, *, presets=False):
    """Compare a report against a fresh inventory from the verified run."""
    require(report["model"] == MODEL and report["revision"] == revision("asr/sensevoice.json")
            and report["version"] == 1 and report["language"] == "zh" and report["itn"] is False
            and report["listeningAcceptance"] == "pending", "回读元数据不匹配")
    host_only = report.get("hostOnly", False)
    require(type(host_only) is bool and report.get("presets", False) is presets, "回读范围不明确")
    for (item, ref), row in zip(samples, report["rows"], strict=True):
        expected = item["text"]
        transcript = row["transcribed"]
        require(row == dict(id=item["id"], sha256=item["sha256"], expected=expected,
                            transcribed=transcript, **differences(expected, transcript, ref)),
                "回读清单、文本或差异已变化")
        yield row, Path(item["file"])


def label(name, host_take, presets=False):
    if presets:
        engine, kind = name.split("-")
        return engine, kind, f"{PRESETS[engine]} · {PASSAGES[kind]}"
    engine = next(k for k in ENGINES if name.startswith(k+"-"))
    parts = name[len(engine)+1:].split("-")
    if parts[0] == "preview":
        role, take, kind = parts[1], host_take, "工程试听"
    elif parts[0] in ("c1", "c2"):
        role, take = parts[2], host_take
        kind = f"第 {parts[0][-1]} 章 · 第 {int(parts[1])+1} 段"
    else:
        role, take = parts[:2]
        kind = KINDS[parts[2]] if len(parts) > 2 else "参考原声"
    title = f"{LABELS[engine]} · {role} · 第 {'abcd'.index(take)+1} 轮 · {kind}"
    return engine, role, title


def player(data, name):
    encoded = base64.b64encode(data).decode("ascii")
    return (f'<audio preload="none" controls aria-label="{html.escape(name)}" '
            f'src="data:audio/wav;base64,{encoded}"></audio>')


def annotation(row):
    notes = []
    for edit in row["edits"]:
        a, b = edit["expected"], edit["actual"]
        notes.append(f'第 {edit["start"]+1} 字附近 · {a or "∅"} → {b or "∅"}')
    return html.escape("　".join(notes) or "忽略标点与空白后相同")


def recording(row, path, name):
    audio = path.read_bytes()
    require(digest(audio) == row["sha256"], "录音已变化")
    return player(audio, name)


def card(row, path, host_take, other=None, *, presets=False):
    engine, role, name = label(row["id"], host_take, presets)
    status = classify(row) if other is None else min(classify(row), classify(other[0]))
    start = (f'<article data-status="{status}" data-engine="{engine}" data-role="{role}">'
             f'<h3>{name}</h3>')
    if other is not None:
        require(all(other[0][k] == row[k] for k in ("id", "expected")), "克隆对照样本不匹配")
        columns = []
        for model, (result, wav) in [("qwen", (row, path)), ("voxcpm", other)]:
            title = SYNTHESIS[model]
            columns.append(f'<div><b>{title}</b>{recording(result, wav, title + " · " + name)}'
                           f'<p>{html.escape(result["transcribed"])}</p>'
                           f'<small data-result="{classify(result)}">{annotation(result)}</small></div>')
        return (start + f'<p>{html.escape(row["expected"])}</p><div class="pair comparison">'
                + "".join(columns) + "</div></article>")
    return (start + f'<div class="data"><div><p><b>文稿</b>{html.escape(row["expected"])}</p>'
            f'<p><b>回读</b>{html.escape(row["transcribed"])}</p>'
            f'<small>{annotation(row)}</small></div>{recording(row, path, name)}</div></article>')


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def chapter_players(hosts):
    chapters, files = [], {}
    if len(hosts) > 1:
        choices = "".join(f'<option value="{k}">第 {"abc".index(k)+1} 轮</option>' for k in hosts)
        chapters.append(f'<label>章节连听<select id="take">{choices}</select></label>')
    for take, host in hosts.items():
        chapters.append(f'<div data-take="{take}">')
        for c, name in enumerate(["渡口", "靠岸"], 1):
            chapters.append(f"<h3>第 {c} 章 · {name}</h3><div class='pair'>")
            for engine in ENGINES:
                directory = host/engine
                metadata = read(directory/"report.json")
                data = (directory/f"chapter-{c}.wav").read_bytes()
                require(digest(data) == metadata["chapters"][c-1]["listening"]["sha256"], "章节已变化")
                prefix = take+"-" if len(hosts) > 1 else ""
                key = f"{prefix}{engine}-chapter-{c}.wav"
                files[key] = data
                chapters.append(f'<div>{LABELS[engine]}{player(data, name + LABELS[engine])}</div>')
            chapters.append("</div>")
        chapters.append("</div>")
    return "".join(chapters), files


def render(root, report, host, destination, *, extra=(), reserve=None, compare=False):
    initial = read(report)
    clone = initial.get("clone", "qwen")
    presets = initial.get("presets", False)
    require(not presets or not (compare or reserve or host or extra), "请单独复核预置样本")
    require(not compare or (clone == "qwen" and not extra), "请用主批回读和补样进行同稿对照")
    batches = [(root, report, host)] + [(root, r, h) for r, h in extra]
    if reserve:
        name = "readback.json" if clone == "qwen" else f"readback-{clone}.json"
        batches.append((reserve, reserve/name, None))
    hosts, records, ids, alternatives = {}, [], set(), {}
    for base, source, folder in batches:
        take = None
        if folder:
            take = read(folder/next(iter(ENGINES))/"report.json")["take"]
            require(take not in hosts, "重复的工程轮次")
            hosts[take] = folder
        report_data = read(source)
        require(report_data.get("clone", "qwen") == clone, "请分别生成不同克隆引擎的复核页")
        if compare:
            second = read(base/"readback-voxcpm.json")
            require(second.get("clone") == "voxcpm", "缺少第二个克隆引擎的实测记录")
            for alternate, audio in checked(base, second):
                require(alternate["id"] not in alternatives, "重复克隆对照")
                alternatives[alternate["id"]] = (alternate, audio)
        for row, path in checked(base, report_data, folder, presets=presets):
            if compare and row["id"].rsplit("-", 1)[-1] not in KINDS:
                continue
            identity = (take if path.parent.name == "recordings" else None, row["id"])
            require(identity not in ids, "重复回读条目")
            ids.add(identity)
            records.append((row, path, take))
    if compare:
        require(set(alternatives) == {r["id"] for r, _, _ in records}, "克隆对照缺项")
        hosts.clear()

    def status(record):
        row = record[0]
        if not compare:
            return classify(row)
        return min(classify(row), classify(alternatives[row["id"]][0]))

    records.sort(key=status)
    chapters, files = chapter_players(hosts)
    counts = [sum(status(record) == i for record in records) for i in range(3)]
    first = next(i for i, count in enumerate(counts) if count)
    tabs = "".join(f'<button data-tab="{i}" aria-pressed="{str(first == i).lower()}">{label} {counts[i]}</button>'
                   for i, label in enumerate(STATUS) if counts[i])
    cards = "".join(card(r, p, t, alternatives.get(r["id"]), presets=presets) for r, p, t in records)
    if presets:
        roles, engines = PASSAGES, PRESETS
        title, note = "四模型预置回读", "每个模型连续合成同样的五句。请留意尾音、气口和跨句音色变化。"
    else:
        present = {label(r["id"], t)[1] for r, _, t in records}
        roles = {r["code"]: r["code"]+" "+r["name"] for r in ROLES.values() if r["code"] in present}
        engines = LABELS
        title = "同一参考的两种克隆" if compare else "试样回读与章节复听"
        note = ("每组使用相同的参考、文稿和种子，按两侧中更需要复核的一侧归类。保留原始响度。" if compare
                else f"两组参考均由 {SYNTHESIS[clone]} 克隆。")

    def options(items):
        return "".join(f'<option value="{k}">{v}</option>' for k, v in items.items())

    template = (ROOT/"inspection.html").read_text(encoding="utf8").replace(
        "<!--TITLE-->", title).replace("<!--NOTE-->", note).replace("<!--UNIT-->", "组" if compare else "条")
    template = template.replace("<!--FILTER-->", "文稿" if presets else "角色").replace(
        "<!--MODEL-->", "预置模型" if presets else "设计模型").replace("<!--ENGINES-->", options(engines))
    template = template.replace("<!--FOOTER-->", " · ".join(roles.values()))
    result = template.replace("<!--CHAPTERS-->", chapters).replace("<!--ROLES-->", options(roles)).replace(
        "<!--TABS-->", tabs).replace("<!--COUNT-->", str(len(records))).replace("<!--CLIPS-->", cards)
    destination.mkdir(mode=0o700)
    (destination/"index.html").write_text(result, encoding="utf8")
    for name, data in files.items():
        (destination/name).write_bytes(data)
    print(dict(zip(STATUS, counts)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--host", type=Path)
    parser.add_argument("--extra-host", type=Path, nargs=2, metavar=("REPORT", "HOST"),
                        action="append", default=[])
    parser.add_argument("--reserve", type=Path)
    parser.add_argument("--compare", action="store_true", help="并排核对同一参考的两种克隆")
    args = parser.parse_args()
    render(args.root, args.report, args.host, args.destination,
           extra=args.extra_host, reserve=args.reserve, compare=args.compare)
