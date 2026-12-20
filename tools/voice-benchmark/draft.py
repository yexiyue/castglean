"""Make private v3 controls and unfinished production sheets, never a public snapshot."""
import argparse
import json
from pathlib import Path
import tempfile

from batch import ROSTER
from paired import SCRIPTS, digest, require, verified, write
from pilot import ENGINES, ROLES
from trial import checked_case
from production import PILOT, ROOT as TEMPLATE_ROOT
from voices import bridge

SHORT = {"qwen-voicedesign": "Q", "voxcpm": "V"}


def sheet(slot, item, all_items, result, alternate=None, *, preview="short"):
    role = ROSTER[slot]
    record = json.loads((TEMPLATE_ROOT / "template.json").read_text(encoding="utf8"))
    record.update({k: role[k] for k in ("name", "gender", "age", "pitch", "timbre", "tags")})
    record.update(id=slot, engine=item["engine"], transcript=item["text"],
                  referenceSha256=item["reference"]["sha256"],
                  previewSha256=item["probes"][preview]["sha256"], previewScript=SCRIPTS[preview])
    record["candidates"] = [
        dict(id=c["key"], modelRevision=c["engine"]+"@"+c["revision"],
             parameters="Metal · TaleChime DesignOptions · 其余默认",
             seed=c["seed"], script=c["text"], design=c["description"], decision="",
             rawSha256=c["rawSha256"], referenceSha256=c.get("reference", {}).get("sha256"),
             technicalRejection=c.get("rejected"))
        for c in all_items if c["take"].split("-")[0] == role["code"]
    ]
    row = record["matrix"][0]
    row.update(engine=result["engine"], model=result["model"], revision=result["revision"],
               language="zh", device=result["device"], use="clone",
               rates=[item["reference"]["rate"]], minMs=1000, maxMs=15000)
    # A measurement is neither a human review nor a license. Keep all gates closed.
    record["trial"] = dict(candidate=item["key"], cloneSeed=result["seed"],
                           probes=item["probes"], pending=["rights", "listening", "selection"])
    if alternate is not None:
        counterpart, = [i for i in alternate["items"] if i["key"] == item["key"]]
        require(alternate["engine"] == "voxcpm"
                and all(alternate[k] == result[k] for k in ("scripts", "seed", "device"))
                and all(counterpart[k] == item[k] for k in ("rawSha256", "reference", "text", "seed")),
                "第二克隆模型未使用相同参考和文稿")
        extra = json.loads((TEMPLATE_ROOT/"template.json").read_text(encoding="utf8"))["matrix"][0]
        extra.update(engine=alternate["engine"], model=alternate["model"],
                     revision=alternate["revision"], language="zh", device=alternate["device"],
                     use="clone", rates=[item["reference"]["rate"]])
        # Only the observed rate is known. Leave the backend duration bounds unconfirmed.
        record["matrix"].append(extra)
        record["trial"]["alternateProbes"] = counterpart["probes"]
    return record


def control(record, take):
    role = ROLES[record["id"]]
    number = "abc".index(take)+1
    name = f'试样 · {role["name"]} · {SHORT[record["engine"]]}{number}'
    return {**record, "name": name,
            "asset": f'trial-{role["code"].lower()}-{record["referenceSha256"][:20]}'}


def transfer(packages, drafts, items):
    packages.mkdir(mode=0o700)
    paths = {v["id"]: packages / (v["id"] + ".voice") for v in items}
    bridge("export", paths, drafts, items)
    with tempfile.TemporaryDirectory() as tmp:
        loaded = Path(tmp)
        identities = bridge("import", paths, loaded, items)
        for voice, identity in zip(items, identities, strict=True):
            key = voice["id"]
            data = (loaded/(key+".wav")).read_bytes()
            require(data == (drafts/(key+".wav")).read_bytes()
                    and digest(data) == voice["referenceSha256"], "私有试样回读不符")
            require(identity["fingerprint"] and identity["assetDigest"], "缺少 v3 身份")
            yield dict(id=key, name=voice["name"], asset=voice["asset"],
                       referenceSha256=voice["referenceSha256"], **identity,
                       packageSha256=digest(paths[key].read_bytes()))


def build(root, host, destination, reserve=None, *, include_voxcpm=False):
    require(not destination.exists(), "请使用全新目录")
    require(list(ROLES) == PILOT, "制作位置已变化")
    primary = verified(root)
    alternate = verified(root, "voxcpm") if include_voxcpm else None
    candidates = list(primary["items"])
    if reserve:
        supplement = verified(reserve)
        require(all(supplement[k] == primary[k] for k in ("engine", "model", "revision", "device", "seed"))
                and len(supplement["items"]) == 2
                and all(i["take"].endswith("-d") for i in supplement["items"]), "补样组合或批次不符")
        candidates.extend(supplement["items"])
    index = {i["key"]: i for i in candidates}
    require(len(index) == len(candidates), "重复候选")
    runs = {e: checked_case(root, primary, host/e, e) for e in ENGINES}
    require(len({c["take"] for c in runs.values()}) == 1, "工程对照轮次不一致")
    take = next(iter(runs.values()))["take"]
    with tempfile.TemporaryDirectory(dir=destination.parent) as tmp:
        stage = Path(tmp)
        records = stage/"private"
        records.mkdir(mode=0o700)
        groups = {}
        for engine, case in runs.items():
            drafts = records/engine
            drafts.mkdir(mode=0o700)
            items = []
            for slot, role in ROLES.items():
                preview = case["previews"][role["code"]]
                item = index[preview["key"]]
                require(item["key"] == f'{engine}-{role["code"]}-{take}', "工程和候选不匹配")
                record = sheet(slot, item, candidates, primary, alternate)
                write(drafts/(slot+".json"), record)
                for suffix, ext, sha in [("", ".wav", "referenceSha256"),
                                         ("-short", ".preview.wav", "previewSha256")]:
                    data = (root/"comparisons"/(item["key"]+suffix+".wav")).read_bytes()
                    require(digest(data) == record[sha], "制作单音频已变化")
                    (drafts/(slot+ext)).write_bytes(data)
                items.append(control(record, take))
            groups[engine] = list(transfer(stage/engine, drafts, items))
        all_assets = [v["asset"] for batch in groups.values() for v in batch]
        require(len(set(all_assets)) == len(PILOT)*len(ENGINES), "重复试样")
        write(records/"controls.json", dict(version=1, take=take, groups=groups))
        (stage/"README.md").write_text(
            f"# 本机四声对照 · 第 {'abc'.index(take)+1} 轮\n\n"
            "使用 v3 音色库和单资产 v3 包。请使用当前构建导入，原有旧库不会自动迁入。\n\n"
            "AI 合成音色，仅供本机内部试用。未完成授权复核与双人盲听，请勿上传、发布或再分发。\n\n"
            "[Q 组试样](qwen-voicedesign/) · [V 组试样](voxcpm/)\n\n"
            "1. 在 CastGlean 音色中心打开「导入音色包」，先在一个目录中多选四个 .voice 文件。"
            "qwen-voicedesign 为 Q 组，voxcpm 为 V 组。核对导入预览后再确认。\n"
            "2. 在「我的音色」试听，或在试验工程手动绑定。两组都选择 Qwen 1.7B Base 克隆，"
            "便于对照相同的朗读模型。需要自动选角时，逐声允许本次使用并设置性别。\n"
            "3. 远川为男旁白，晴汀为女旁白，时栩为青年男声，小榆为青年女声。"
            "试样带独立身份和标记，不会自动取得官方音色资格。\n\n"
            "private 内是制作草稿、原始参考与核对记录。没有评审人、分数或公开发行凭据。"
            "本轮用于工程对照，实际取舍需另行听评。\n", encoding="utf8")
        stage.rename(destination)
    print(f"{len(groups)} 组 · {len(all_assets)} 个私有 v3 试样 · 已核对导入、重试和参考字节")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("host", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--reserve", type=Path)
    parser.add_argument("--include-voxcpm", action="store_true", help="核对并附上 VoxCPM 的克隆记录")
    args = parser.parse_args()
    build(args.root.resolve(), args.host.resolve(), args.destination.absolute(), args.reserve,
          include_voxcpm=args.include_voxcpm)
