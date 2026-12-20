"""Project a privately authorized selection onto the official, unscored review path."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from paired import CLONES, SCRIPTS, digest, inference_rows, measure, probe_seeds, require, write
from readback import differences
from production import KEY, RIGHTS, fields
from release_review import review
from screened import ATTRIBUTION, TERMS, classify, evidence_hash, outcome
import selection


def read(path):
    require(not path.is_symlink() and path.is_file(), "缺少文件或引用了链接")
    return json.loads(path.read_bytes())


def approval(path, sha, frozen, rows):
    grant = read(path)
    require(digest(path.read_bytes()) == sha and grant["selectionSha256"] == frozen
            and grant["decision"] == "publisher-selection" and grant["terms"] == TERMS
            and grant["permissions"] == RIGHTS and grant["attribution"] == ATTRIBUTION,
            "需独立确认冻结名单、定稿及许可")
    fields(grant, ["reviewer", "authorization"])
    require([r["id"] for r in grant["voices"]] == [v["id"] for v in rows],
            "签发范围与名单不符")
    return grant


def configuration(row):
    return {k: row[k] for k in KEY}


def trial(row, record, measurements, checks, seed):
    probes = {}
    for kind, script in SCRIPTS.items():
        check = checks[kind]
        require(all(check[k] == val for k, val in differences(
            script, check["transcribed"], record["transcript"]).items()), "回读疑点发生变化")
        actual_seed = seed
        if row["device"] == "metal":
            actual_seed = probe_seeds(row["engine"]).get(record["selected"]+"-"+kind, seed)
        probes[kind] = dict(**measurements[kind], readback=check, script=script, seed=actual_seed)
    evidence = dict(referenceSha256=record["referenceSha256"], configuration=configuration(row),
                    probes=probes)
    return dict(**configuration(row), **outcome(evidence), trial=evidence)


def supplemental(directory, records, *, retry=False):
    """Recheck the whole input, revision, waveforms and timings of an independent run."""
    proof = read(directory / "proof.json")
    engine = proof["engine"]
    device = proof["device"]
    require(engine in CLONES and device in (("metal", "cpu") if retry else ("cpu",))
            and proof["model"] == CLONES[engine][0], "补验模型不匹配")
    jobs = []
    for record in records:
        basis = device if retry else "metal"
        row, = [r for r in record["matrix"] if r["engine"] == engine and r["device"] == basis]
        probes = row["trial"]["probes"]
        kinds = [k for k in SCRIPTS if not retry or classify(probes[k]["readback"]) == 0]
        if kinds:
            jobs.append((record, row, kinds))
    refs = [r["id"] + "\t" + r["transcript"] for r, _, _ in jobs]
    names = [r["id"]+"-"+k for r, _, kinds in jobs for k in kinds]
    lines = [f"{r['id']}-{k}|{r['id']}|{SCRIPTS[k]}||{proof['seed']}"
             for r, _, kinds in jobs for k in kinds]
    log = (directory / "run.log").read_text().splitlines()
    require((directory / "references.tsv").read_text().splitlines() == refs
            and (directory / "lines.txt").read_text().splitlines() == lines
            and [s for s in log if s.startswith("revision ")] == ["revision "+proof["revision"]]
            and [row["id"] for row in proof["readback"]] == names, "补验输入或回读不符")
    timings = inference_rows(log, names)
    checks = {row["id"]: row for row in proof["readback"]}
    for record, row, kinds in jobs:
        key = record["id"]
        require(digest((directory / (key+".wav")).read_bytes()) == record["referenceSha256"]
                and all(row[k] == proof[k] for k in ("engine", "model", "revision")), "补验参考或修订不符")
        metrics, readback = {}, {}
        for kind in kinds:
            name = key+"-"+kind
            info = measure((directory / (name+".wav")).read_bytes(), 30)
            info["seconds"] = timings[name][0]
            require(info == proof["measurements"][name] and info["ms"] == timings[name][1],
                    "补验录音或计时不符")
            metrics[kind], readback[kind] = info, checks[name]
        if not retry:
            record["matrix"].append(trial(dict(row, device="cpu"), record, metrics, readback,
                                          proof["seed"]))
            continue
        for k in kinds:
            probe = row["trial"]["probes"][k]
            require("retry" not in probe and all(readback[k][name] == val for name, val in
                    differences(SCRIPTS[k], readback[k]["transcribed"], record["transcript"]).items()),
                    "重复补验或回读不符")
            probe["retry"] = dict(**metrics[k], seed=proof["seed"], script=SCRIPTS[k], readback=readback[k])
        row.pop("reason", None)
        row.update(outcome(row["trial"]))


def edition_record(record, grant):
    take, = [c for c in record["candidates"] if c["id"] == record["selected"]]
    original = record.pop("trial")
    require(original["candidate"] == take["id"] and original["pending"] == ["rights", "release"],
            "制作单状态或候选不符")
    record.pop("checks")
    record["referenceReadback"] = original["readback"]["reference"]
    record["matrix"] = [
        trial(row, record, original[name],
              {kind: original["readback"][row["engine"]+"-"+kind] for kind in SCRIPTS}, original["cloneSeed"])
        for row, name in zip(record["matrix"], ("probes", "alternateProbes"), strict=True)
    ]
    record["reviewer"] = grant["reviewer"]
    record["proof"] = dict.fromkeys(RIGHTS, grant["authorization"])
    record["license"] = dict(attribution=ATTRIBUTION, terms=TERMS,
                             source="CastGlean 原创文稿与 AI 合成设计 · " + take["modelRevision"])
    return record


def issue(prepared, frozen, authorization, auth_sha, output, cpu=(), recheck=()):
    require(not output.exists() and not output.is_symlink(), "请指定新的私有输出目录")
    rows = selection.load(prepared/"selection.json", frozen)
    grant = approval(authorization, auth_sha, frozen, rows)
    records = []
    for item in grant["voices"]:
        path = prepared/"records"/(item["id"]+".json")
        require(item["recordSha256"] == digest(path.read_bytes()), "签发范围内的制作单已变化")
        records.append(edition_record(read(path), grant))
    selection.match(rows, records)
    for directory in cpu:
        supplemental(directory, records)
    for directory in recheck:
        supplemental(directory, records, retry=True)
    with TemporaryDirectory(dir=output.parent) as directory:
        target = Path(directory)
        for record in records:
            key = record["id"]
            record["approval"] = {k: grant[k] for k in ("decision", "terms", "selectionSha256", "permissions")}
            record["approval"].update(evidenceSha256=evidence_hash(record), authorizationSha256=auth_sha)
            wavs = []
            for suffix in (".wav", ".preview.wav"):
                source = prepared/"records"/(key+suffix)
                require(not source.is_symlink(), "拒绝链接")
                wavs.append(source.read_bytes())
                (target / source.name).write_bytes(wavs[-1])
            review(record, *wavs, selection_sha=frozen)
            write(target/(key+".json"), record)
        target.rename(output)
    return len(records)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("prepared", type=Path)
    parser.add_argument("frozen")
    parser.add_argument("authorization", type=Path)
    parser.add_argument("auth_sha")
    parser.add_argument("output", type=Path)
    parser.add_argument("--cpu", type=Path, action="append", default=[])
    parser.add_argument("--recheck", type=Path, action="append", default=[])
    print("核对完成", issue(**vars(parser.parse_args())))
