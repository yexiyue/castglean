"""Bind a partial release to a separately pinned production selection."""
import json
from pathlib import Path

from production import KEY, PILOT, PLAN, digest, require, valid_sha256


def check_order(stage, ids):
    if stage == "selected":
        wanted = set(ids)
        require(ids and ids == [key for key in PLAN if key in wanted], "入选位置为空、重复、未知或乱序")
    else:
        require(stage in ("pilot", "full") and ids == (PILOT if stage == "pilot" else list(PLAN)),
                "分组或官方身份")


def entry(voice):
    """Same projection before review and after importing the finished package."""
    row = voice["matrix"][voice["previewIndex"]]
    preview = (voice["files"]["preview"]["sha256"] if "files" in voice else voice["previewSha256"])
    profile = {k: voice[k] for k in
               ("name", "gender", "age", "pitch", "timbre", "tags", "engine", "previewScript")}
    profile["previewModel"] = {k: row[k] for k in KEY}
    return dict(id=voice["id"], asset=voice["asset"], referenceSha256=voice["referenceSha256"],
                transcriptSha256=digest(voice["transcript"].encode()), previewSha256=preview,
                profileSha256=digest(json.dumps(profile, sort_keys=True).encode()))


def validate(selection):
    require(set(selection) == {"version", "batch", "voices"} and type(selection["version"]) is int
            and selection["version"] == 1 and valid_sha256(selection["batch"])
            and isinstance(selection["voices"], list), "冻结名单格式")
    rows = selection["voices"]
    hashes = {"referenceSha256", "transcriptSha256", "previewSha256", "profileSha256"}
    for row in rows:
        require(isinstance(row, dict) and set(row) == hashes | {"id", "asset"}
                and isinstance(row["id"], str) and isinstance(row["asset"], str) and row["asset"]
                and all(valid_sha256(row[h]) for h in hashes), "入选身份或录音摘要")
    check_order("selected", [row["id"] for row in rows])
    for key in ("asset", "referenceSha256", "previewSha256"):
        require(len({row[key] for row in rows}) == len(rows), f"入选录音或身份重复 {key}")
    return rows


def load(path, expected):
    path = Path(path)
    require(path.is_file() and not path.is_symlink() and 0 < path.stat().st_size <= 1 << 20, "冻结名单文件")
    raw = path.read_bytes()
    require(digest(raw) == expected, "冻结名单摘要不符")
    return validate(json.loads(raw))


def match(rows, voices):
    require(rows == [entry(v) for v in voices], "发行内容与冻结名单不符")
