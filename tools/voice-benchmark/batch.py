"""Extend the four-role pilot locally. Keep the original trials and all decisions separate."""
import argparse
import json
from pathlib import Path

from paired import CLONES, SCRIPTS, produce, reference_rows, verified
from pilot import ENGINES, EXTRA, GROUPS, ROLES, design, requests
from production import PILOT, PLAN, require, slot_group, validate_profile

ROSTER = ROLES | EXTRA
DESIGNS = {"design-" + engine: engine for engine in ENGINES}


def check_roster():
    require(list(ROLES) == PILOT and list(EXTRA) == [k for k in PLAN if k not in PILOT],
            "画像与制作表不一致")
    for field in ("code", "name", "script", "design"):
        require(len({r[field] for r in ROSTER.values()}) == len(PLAN), "画像重复 " + field)
    for key, role in ROSTER.items():
        validate_profile(dict(id=key, **role))
        require(role["code"].isascii() and role["code"].isalnum()
                and role["script"] not in SCRIPTS.values()
                and not any(c in role[k] for c in "|\r\n\t" for k in ("script", "design")),
                "编号或输入文本不合法")
    rows = list(requests()) + [s for g in GROUPS for s in requests(group=g)]
    require(len({s.split("|")[1] for s in rows}) == len(rows) == 3 * len(PLAN),
            "三轮种子重复或缺项")


def check_group(folder, group):
    """Recheck the exact planned group even if another folder has valid recordings."""
    for engine in ENGINES:
        meta = json.loads((folder/engine/"run.json").read_text(encoding="utf8"))
        require(meta.get("group") == group and "reserve" not in meta, "分组或轮次错位")
    counts = {role["code"]: 0 for key, role in EXTRA.items() if slot_group(key) == group}
    hashes = set()
    for item, data in reference_rows(folder):
        if data is None:
            print(item["key"], item["rejected"], flush=True)
            continue
        counts[item["take"].split("-")[0]] += 1
        hashes.add(item["reference"]["sha256"])
    require(counts and min(counts.values()) >= 3 and len(hashes) == sum(counts.values()),
            f"{group} 的独立参考不足，请先复查制作记录")


def run(root, bench_dir, groups, stages):
    check_roster()
    for stage in stages:
        for group in groups:
            folder = root / group
            folder.mkdir(parents=True, mode=0o700, exist_ok=True)
            print(stage, group, flush=True)
            if stage in DESIGNS:
                engine = DESIGNS[stage]
                if not (folder/engine/"run.json").exists():
                    design(folder, engine, group=group, bench_dir=bench_dir)
                continue
            check_group(folder, group)
            if not (folder/CLONES[stage][2]/"results.json").exists():
                produce(folder, bench_dir, stage)
            else:
                verified(folder, stage)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--bench-dir", required=True, type=Path)
    parser.add_argument("--groups", choices=GROUPS, nargs="+", default=GROUPS)
    stages = (*DESIGNS, *CLONES)
    parser.add_argument("--stages", choices=stages, nargs="+", default=stages)
    args = parser.parse_args()
    run(args.root.resolve(), args.bench_dir.resolve(), args.groups, args.stages)
