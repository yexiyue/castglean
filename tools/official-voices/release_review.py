"""Validate the applicable release decision and project only public fields."""
from production import (CHECKS, KEY, LISTEN, RIGHTS, audio, digest, fields, require,
                        validate_public, validate_reference, validate_selection)
from screened import check_edition


def review(record, reference, preview, *, selection_sha=None):
    fields(record.get("proof", {}), RIGHTS)
    fields(record, ["reviewer", "selected"])
    validate_selection(record)
    selected = selection_sha is not None
    if selected:
        check_edition(record, selection_sha)
    else:
        require(all(record["checks"][k] is True for k in CHECKS), "素材复核")
        require(not any(r["status"] == "tested" for r in record["matrix"]), "未授权定稿")
    require(digest(reference) == record["referenceSha256"] and
            digest(preview) == record["previewSha256"] and reference != preview, "复核音频摘要")
    audio(preview, 30)
    rate, duration = audio(reference, 60)
    voice = {k: record[k] for k in
             "id asset name gender age pitch timbre tags transcript engine previewIndex previewScript".split()}
    voice["license"] = {k: record["license"][k] for k in ("source", "attribution", "terms")}
    voice["license"]["permissions"] = RIGHTS
    voice["matrix"] = []
    for row in record["matrix"]:
        result = {k: row[k] for k in KEY + ["status"]}
        if row["status"] == "passed":
            require(all(row["checks"][k] is True for k in LISTEN), "听检未通过")
            ratings = row["ratings"]
            require(len(ratings) == 2 and len({r["reviewer"].strip().casefold() for r in ratings}) == 2,
                    "两人独立盲评")
            for r in ratings:
                fields(r, ["reviewer"])
                require(len(r["scores"]) == 3 and all(type(x) is int and 1 <= x <= 5
                                                     for x in r["scores"]), "分值")
            result["means"] = [sum(pair)/2 for pair in zip(*(r["scores"] for r in ratings))]
            for key in ("rates", "minMs", "maxMs"):
                result[key] = row[key]
        elif row["status"] == "tested":
            result.update(referenceRate=rate, referenceMs=round(duration))
        elif row["status"] == "failed":
            result["reason"] = row["reason"]
        voice["matrix"].append(result)
    validate_public(voice, selected=selected)
    validate_reference(voice, reference)
    return voice
