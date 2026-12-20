"""Private production records and review gates. No audio or approvals supplied."""
import hashlib
import json
import re
import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PLAN = json.loads((ROOT / "plan.json").read_text())
RIGHTS = "redistribution preview cloning synthesis".split()
CHECKS = "singleSpeaker noMusic noNoise transcript sourceReviewed".split()
LISTEN = "shortDialogue longNarration numbersNames emotionalParagraphs duration noLeak noErrors noRepeat stable distinct".split()
KEY = "engine model revision language device use".split()
PILOT = ["narrator-01", "narrator-02", "young-m-01", "young-f-01"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def filled(value):
    return isinstance(value, str) and value == value.strip() and value.lower() not in (
        "", "unknown", "pending", "tbd", "n/a", "待定", "未确认", "未知", "待核验", "无"
    )


def fields(record, keys):
    missing = [key for key in keys if not filled(record.get(key))]
    require(not missing, f"缺失或待确认 {missing}")


def audio(data, limit):
    # Keep the production minimum independent of short chapter utterances.
    return pcm16(data, limit, min_ms=1000)


def pcm16(data, limit, *, min_ms):
    # Canonical PCM only. Reject trailing chunks, including private recorder metadata.
    require(len(data) >= 44, "WAV header")
    riff, size, wave, fmt, n, codec, channels, rate, speed, align, bits, tag, count = (
        struct.unpack_from("<4sI4s4sIHHIIHH4sI", data))
    require((riff, size, wave, fmt, n, codec, channels, speed, align, bits, tag, count) ==
            (b"RIFF", len(data)-8, b"WAVE", b"fmt ", 16, 1, 1, rate*2, 2, 16,
             b"data", len(data)-44) and 8000 <= rate <= 96000 and count % 2 == 0,
            "需标准单声道 PCM16 WAV")
    require(0 < min_ms <= count * 1000 / speed <= limit * 1000, "异常时长")
    peak = max(abs(x) for x, in struct.iter_unpack("<h", data[44:]))
    require(0 < peak < 32767, "静音或削波")
    return rate, count * 1000 / speed


def slot_group(key):
    return key.rsplit("-", 1)[0]


def validate_profile(v):
    group = slot_group(v["id"])
    if group.startswith(("young-", "mature-")):
        ages = ("青年",) if group.startswith("young-") else ("成熟", "中年")
        gender = "男" if group.endswith("-m") else "女"
        require(v["gender"] in (gender, gender+"声") and v["age"] in ages,
                f'{v["id"]} 配音性别或年龄感与分组不符')
    trait = PLAN[v["id"]]
    require(any(trait in text for text in (v["age"], v["pitch"], v["timbre"], *v["tags"])),
            f'{v["id"]} 的公开画像缺少制作表特征「{trait}」')


def validate_public(v, *, selected=False):
    """Validate the catalog before downloading or opening any member files."""
    fields(v, "id asset name gender age pitch timbre transcript previewScript".split())
    require(v["id"] in PLAN and re.fullmatch("[a-z0-9_-]{1,64}", v["asset"]), "身份")
    require(v["engine"] is None or filled(v["engine"]), "设计来源")
    require(isinstance(v["tags"], list) and v["tags"] and all(map(filled, v["tags"])), "标签")
    validate_profile(v)
    require(v["previewScript"] != v["transcript"], "试听复用参考稿")
    fields(v["license"], ["source", "attribution", "terms"])
    require(v["license"]["permissions"] == RIGHTS, "授权范围")
    seen = set()
    for row in v["matrix"]:
        fields(row, KEY)
        key = tuple(row[k] for k in KEY)
        require(key not in seen and row["language"] == "zh", "重复组合或语言错误")
        seen.add(key)
        if row["status"] in ("passed", "tested"):
            require((row["status"] == "tested") == selected, "实测与人工通过状态不能混用")
            require(row["use"] == "clone" and row["device"] in ("cpu", "metal"),
                    "通过项须为宿主支持的中文克隆路径")
            if selected:
                require(type(row["referenceRate"]) is int and 8000 <= row["referenceRate"] <= 96000
                        and type(row["referenceMs"]) is int and 1000 <= row["referenceMs"] <= 60000,
                        "实测参考格式")
                continue
            means = row["means"]
            require(len(means) == 3 and all(type(x) in (float, int) and x in (4, 4.5, 5)
                                            for x in means), "评分不足")
            require(isinstance(row["rates"], list) and row["rates"]
                    and all(type(x) is int and x > 0 for x in row["rates"])
                    and type(row["minMs"]) is int and type(row["maxMs"]) is int
                    and 0 < row["minMs"] <= row["maxMs"], "引擎范围")
        else:
            require(row["status"] in ("failed", "untested"), "结果")
            if row["status"] == "failed":
                fields(row, ["reason"])
    i = v["previewIndex"]
    require(type(i) is int and 0 <= i < len(v["matrix"]) and
            v["matrix"][i]["status"] == ("tested" if selected else "passed"), "试听须来自通过组合")


def validate_reference(v, data):
    rate, ms = audio(data, 60)
    for row in v["matrix"]:
        if row["status"] == "passed":
            require(rate in row["rates"] and row["minMs"] <= ms <= row["maxMs"], "参考超出引擎范围")
        elif row["status"] == "tested":
            require((rate, round(ms)) == (row["referenceRate"], row["referenceMs"]), "参考不符实测")


def valid_sha256(value):
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def validate_selection(record):
    ids, recordings = set(), set()
    for candidate in record["candidates"]:
        fields(candidate, ["id", "modelRevision", "parameters", "script", "design", "decision"])
        require("seed" in candidate and candidate["id"] not in ids, "候选记录")
        ids.add(candidate["id"])
        selected = candidate["id"] == record["selected"]
        if candidate.get("technicalRejection") is not None:
            require(filled(candidate["technicalRejection"]) and valid_sha256(candidate.get("rawSha256")),
                    "技术失败记录缺少原因或原始录音摘要")
            require(not selected, "技术失败的候选不得入选")
            continue
        reference_sha = candidate.get("referenceSha256")
        require(valid_sha256(reference_sha) and reference_sha not in recordings,
                "候选录音摘要缺失、无效或重复")
        recordings.add(reference_sha)
        if selected:
            require(candidate["script"] == record["transcript"], "入选逐字稿")
            require(reference_sha == record["referenceSha256"], "入选候选与参考录音不符")
    require(len(recordings) >= 3 and record["selected"] in ids, "至少三个可用候选且选择一项")
