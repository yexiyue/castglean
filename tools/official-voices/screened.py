"""Unscored compatibility evidence for an explicitly approved, frozen edition."""
import json
import math

from production import KEY, RIGHTS, digest, fields, require, valid_sha256

ATTRIBUTION = "TaleTwill"
TERMS = (f"仅限非商业用途。允许公开分发、试听、参考克隆与合成，须署名 {ATTRIBUTION} 并标明 AI 合成。"
         "禁止冒充他人、诈骗或传播虚假信息。")
PROBES = ("short", "numbers", "long", "emotion")


# Only these literal script ambiguities are separated. Other differences remain open.
SAME_SOUND = {("它", "他"), ("她", "他"), ("舟", "州"), ("舟", "周")}


def classify(row):
    if not row["edits"]:
        return 2
    if all(e["op"] == "replace" and (e["expected"], e["actual"]) in SAME_SOUND
           for e in row["edits"]):
        return 1
    return 0


def outcome(trial):
    """One controlled retest can clear a screening flag. Neither result is a rating."""
    for probe in trial["probes"].values():
        if classify(probe["readback"]) == 0:
            retry = probe.get("retry")
            if not retry or classify(retry["readback"]) == 0:
                return dict(status="failed", reason="同稿回读存在待核对的差异，暂不自动推荐。")
    return dict(status="tested")


def evidence_hash(record):
    """Bind the sign-off to the actual per-voice source, permission and tested configurations."""
    keys = ("id", "asset", "engine", "selected", "referenceSha256", "transcript", "license", "proof",
            "reviewer", "previewSha256", "previewScript", "previewIndex", "matrix", "candidates", "referenceReadback")
    return digest(json.dumps({k: record[k] for k in keys}, sort_keys=True, allow_nan=False).encode())


def check_readback(row, expected, sha):
    fields(row, ["transcribed", "expected"])
    require(row["expected"] == expected and row["sha256"] == sha
            and isinstance(row["edits"], list) and isinstance(row["flags"], list),
            "回读与文稿或录音不一致")


def check_probe(probe, reference, hashes, text):
    sha = probe["sha256"]
    require(valid_sha256(sha) and sha != reference and sha not in hashes
            and type(probe["rate"]) is int and 8000 <= probe["rate"] <= 96000
            and type(probe["ms"]) is int and 1000 <= probe["ms"] <= 30000
            and type(probe["peak"]) is int and 0 < probe["peak"] < 32767
            and math.isfinite(probe["rmsDb"]) and probe["rmsDb"] < 0
            and math.isfinite(probe["seconds"]) and probe["seconds"] > 0, "克隆实测信息不完整")
    hashes.add(sha)
    check_readback(probe["readback"], text, sha)


def check_edition(record, selection_sha):
    grant = record.get("approval") or {}
    require(valid_sha256(selection_sha) and grant.get("selectionSha256") == selection_sha
            and valid_sha256(grant.get("authorizationSha256"))
            and grant.get("decision") == "publisher-selection"
            and grant.get("permissions") == RIGHTS and grant.get("terms") == TERMS,
            "缺少发行人定稿或非商业授权")
    require(record["license"]["terms"] == TERMS and record["license"]["attribution"] == ATTRIBUTION,
            "非商业许可或署名不一致")
    require(grant.get("evidenceSha256") == evidence_hash(record), "签发后制作证据发生变化")
    check_readback(record["referenceReadback"], record["transcript"], record["referenceSha256"])
    selected, = [c for c in record["candidates"] if c["id"] == record["selected"]]
    require(selected["modelRevision"].startswith(record["engine"]+"@")
            and selected["modelRevision"] in record["license"]["source"], "参考来源修订不符")
    scripts = {}
    for index, row in enumerate(record["matrix"]):
        trial = row["trial"]
        require(all(row.get(k) == v for k, v in outcome(trial).items())
                and "ratings" not in row and "means" not in row and "checks" not in row,
                "定稿兼容性记录与回读不符，或含听评分或人工结论")
        require(trial["configuration"] == {k: row[k] for k in KEY}
                and trial["referenceSha256"] == record["referenceSha256"]
                and set(trial["probes"]) == set(PROBES), "实测组合、参考或试验项目不符")
        hashes = set()
        for kind, probe in trial["probes"].items():
            text = scripts.setdefault(kind, probe["script"])
            require(text == probe["script"] and text != record["transcript"], "实测稿不同或复用参考")
            check_probe(probe, record["referenceSha256"], hashes, text)
            if retry := probe.get("retry"):
                require(classify(probe["readback"]) == 0 and retry["script"] == text
                        and type(retry["seed"]) is int and retry["seed"] != probe["seed"],
                        "只允许对待核对的同稿录音换种子补验")
                check_probe(retry, record["referenceSha256"], hashes, text)
        if index == record["previewIndex"]:
            require(any(p["sha256"] == record["previewSha256"] and p["script"] == record["previewScript"]
                        for p in trial["probes"].values()), "试听并非标注组合的实测录音")
    require(len(set(scripts.values())) == len(PROBES), "实测稿重复或缺失")
