"""Build or independently verify a local official voice snapshot."""
import argparse
import json
from functools import cache
import re
import subprocess
import tempfile
from pathlib import Path

from layout import check_tree, groups, members, packages, voice_paths
import selection
from screened import ATTRIBUTION, TERMS
from release_review import review
from production import (KEY, PLAN, PILOT, ROOT, audio, digest, require,
                        validate_public, validate_reference)

LIMITS = {".voice": 16 << 20, ".wav": 6 << 20, ".json": 1 << 20}
# Only this exact historical snapshot can use the previous attribution.
FIRST_CATALOG = "98193cf26704452db84a02737dea32d8063004b23d49101f62fefcdf7df99f80"
FIRST_TERMS = TERMS.replace(ATTRIBUTION, "CastGlean")


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, indent=2, allow_nan=False)
            + "\n").encode()


def read(path):
    require(not path.is_symlink() and path.is_file() and
            0 < path.stat().st_size <= LIMITS[path.suffix], f"文件或大小异常 {path.name}")
    return path.read_bytes()


def descriptor(root, path):
    data = read(path)
    return {"path": path.relative_to(root).as_posix(), "bytes": len(data), "sha256": digest(data)}


@cache
def executable():
    # Resolve Cargo's actual target path once, including custom target directories.
    result = subprocess.run(["cargo", "build", "--locked", "--message-format=json"],
                            cwd=ROOT, stdout=subprocess.PIPE, check=True)
    for line in result.stdout.splitlines():
        message = json.loads(line)
        if (message.get("target", {}).get("name") == "official-voices"
                and message.get("executable")):
            return message["executable"]
    raise ValueError("找不到打包程序")


def package_metadata(v):
    item = {k: v[k] for k in ("asset", "name", "transcript", "engine")}
    item["description"] = " · ".join([v["gender"], v["age"], v["pitch"], v["timbre"], "、".join(v["tags"])])
    terms = v.get("license", {}).get("terms")
    if terms in (TERMS, FIRST_TERMS):
        item["description"] += " · " + terms
    return item


def bridge(command, package_paths, folder, voices):
    items = []
    for v in voices:
        item = package_metadata(v)
        item.update(package=str(package_paths[v["id"]]),
                    reference=str(folder / (v["id"] + ".wav")))
        items.append(item)
    result = subprocess.run([executable(), command],
                            cwd=ROOT, input=encode(items), capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip() or "voice transfer failed")
    if command == "import":
        return json.loads(result.stdout)


def imported(root, voices):
    with tempfile.TemporaryDirectory() as folder:
        folder = Path(folder)
        identities = bridge("import", packages(root, voices), folder, voices)
        for v, identity in zip(voices, identities, strict=True):
            wav = (folder / (v["id"] + ".wav")).read_bytes()
            validate_reference(v, wav)
            identity.update(referenceSha256=digest(wav),
                            transcriptSha256=digest(v["transcript"].encode()))
        return identities


def files(root, v, write=False):
    paths = voice_paths(v["id"])
    license_path = root / paths["license"]
    if write:
        license_path.write_bytes(encode(v["license"]))
    require(read(license_path) == encode(v["license"]), "许可不一致")
    audio(read(root / paths["preview"]), 30)
    return {kind: descriptor(root, root / path) for kind, path in paths.items()}


def public_fields(catalog):
    require(set(catalog) == {"version", "stage", "release", "minClient", "groups",
                             "voices", "quality"}, "非公开目录字段")
    fields = set(("id asset name gender age pitch timbre tags transcript engine previewIndex "
                  "previewScript license matrix fingerprint assetDigest referenceSha256 "
                  "transcriptSha256 files").split())
    for v in catalog["voices"]:
        require(set(v) == fields, "非公开音色字段")
        require(set(v["license"]) == {"source", "attribution", "terms", "permissions"},
                "非公开许可字段")
        for row in v["matrix"]:
            extra = {"tested": ["referenceRate", "referenceMs"],
                     "passed": ["means", "rates", "minMs", "maxMs"], "failed": ["reason"],
                     "untested": []}[row["status"]]
            require(set(row) == set(KEY + ["status"] + extra), "非公开评审字段")


def compare_releases(previous, current):
    require(previous["release"] != current["release"], "发布版本重复")
    assets = {v["asset"]: v for v in previous["voices"]}
    references = {v["referenceSha256"]: v for v in previous["voices"]}
    for voice in current["voices"]:
        old = assets.get(voice["asset"])
        if old:
            require(all(old[k] == voice[k] for k in ("id", "referenceSha256", "transcriptSha256")),
                    "原资产身份已改变")
            if package_metadata(old) == package_metadata(voice):
                require(old["files"]["package"] == voice["files"]["package"]
                        and old["assetDigest"] == voice["assetDigest"]
                        and old["fingerprint"] == voice["fingerprint"],
                        "未变更资产必须复用原包，请在构建时传入 --previous")
        same_audio = references.get(voice["referenceSha256"])
        if same_audio:
            require(same_audio["asset"] == voice["asset"], "重复使用历史参考")


def checked_catalog(raw, expected):
    require(0 < len(raw) <= LIMITS[".json"], "目录大小")
    require(digest(raw) == expected, "目录摘要")
    catalog = json.loads(raw)
    require(raw == encode(catalog) and type(catalog["version"]) is int and
            catalog["version"] == 1 and catalog["stage"] in ("pilot", "full", "selected"), "目录版本")
    public_fields(catalog)
    for field in ("release", "minClient"):
        require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[a-z0-9.-]+)?", catalog[field]), field)
    voices = catalog["voices"]
    ids = [v["id"] for v in voices]
    selection.check_order(catalog["stage"], ids)
    require(catalog["groups"] == groups(ids), "分组或官方身份")
    terms, credit = (FIRST_TERMS, "CastGlean") if expected == FIRST_CATALOG else (TERMS, ATTRIBUTION)
    for voice in voices:
        selected = catalog["stage"] == "selected"
        validate_public(voice, selected=selected)
        if selected:
            require(voice["license"]["terms"] == terms
                    and voice["license"]["attribution"] == credit, "非商业许可或署名不一致")
    for field in ("asset", "fingerprint", "referenceSha256"):
        require(len({v[field] for v in voices}) == len(ids), "重复 " + field)
    references = {v["referenceSha256"] for v in voices}
    previews = {v["files"]["preview"]["sha256"] for v in voices}
    require(len(previews) == len(ids) and not references & previews, "试听重复或复用参考")
    for filename, info in members(catalog):
        require(set(info) == {"path", "sha256", "bytes"} and info["path"] == filename
                and type(info["bytes"]) is int and 0 < info["bytes"] <= LIMITS[Path(filename).suffix]
                and re.fullmatch(r"[0-9a-f]{64}", info["sha256"]), "文件描述无效")
    return catalog


def check(root, expected):
    require(not root.is_symlink(), "目录不能是符号链接")
    catalog = checked_catalog(read(root / "catalog.json"), expected)
    check_tree(root, catalog)
    voices = catalog["voices"]
    for v in voices:
        actual = files(root, v)
        require(actual == v["files"], "路径、字节数或摘要不一致")
    report = root / "quality.json"
    require(catalog["quality"] == descriptor(root, report) and
            read(report) == encode({v["id"]: v["matrix"] for v in voices}), "质量报告")
    for actual, v in zip(imported(root, voices), voices, strict=True):
        require(all(v[k] == val for k, val in actual.items()), "资产摘要不一致")
    for v in voices:
        imported(root, [v])
    return catalog


def export_packages(source, root, voices, reviewed, history):
    # Creating a new library asset assigns created_at_unix. Re-exporting the same
    # recording from scratch would therefore change its metadata digest.
    old_assets = {}
    for folder, catalog in history:
        for old in catalog["voices"]:
            old_assets.setdefault(old["asset"], []).append((folder, old))
    fresh = []
    for voice in voices:
        key = voice["id"]
        for folder, old in old_assets.get(voice["asset"], []):
            require(old["id"] == key and old["referenceSha256"] == reviewed[key]
                    and old["transcript"] == voice["transcript"], "原资产身份已改变")
            if package_metadata(old) != package_metadata(voice):
                continue
            path = voice_paths(key)["package"]
            data = read(folder / path)
            require(digest(data) == old["files"]["package"]["sha256"], "历史包已经变化")
            (root / path).write_bytes(data)
            break
        else:
            fresh.append(voice)
    if fresh:
        bridge("export", packages(root, fresh), source, fresh)


def build(source, output, stage, release, minimum, previous=(), *, frozen=None):
    require(not output.exists() and not output.is_symlink(), "输出目录已存在")
    require(stage in ("pilot", "full", "selected") and (stage == "selected") == (frozen is not None),
            "入选发行须单独指定冻结名单及其摘要")
    rows = selection.load(*frozen) if frozen is not None else None
    ids = [r["id"] for r in rows] if rows else (PILOT if stage == "pilot" else list(PLAN))
    if rows:
        expected = {key + ext for key in ids for ext in (".json", ".wav", ".preview.wav")}
        require({f.name for f in source.iterdir()} == expected, "制作单目录与冻结名单不符")
    history = []
    for folder, pin in previous:
        directory = Path(folder).resolve()
        history.append((directory, check(directory, pin)))
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        root = Path(tmp)
        voices = []
        reviewed = {}
        for key in ids:
            record = json.loads(read(source / (key + ".json")))
            require(record["id"] == key, "制作单身份")
            reference = source / (key + ".wav")
            require(reference.stat().st_size <= 12 << 20 and not reference.is_symlink(), key)
            preview = read(source / (key + ".preview.wav"))
            try:
                v = review(record, reference.read_bytes(), preview,
                           selection_sha=frozen[1] if frozen else None)
                reviewed[key] = record["referenceSha256"]
            except (ValueError, KeyError, TypeError) as exc:
                raise ValueError(f"{key}: {exc}") from exc
            sample = root / voice_paths(key)["preview"]
            sample.parent.mkdir(parents=True, exist_ok=True)
            sample.write_bytes(preview)
            voices.append(v)
        if rows:
            selection.match(rows, [dict(v, referenceSha256=reviewed[v["id"]],
                                        previewSha256=digest(read(root / voice_paths(v["id"])["preview"])))
                                   for v in voices])
        export_packages(source, root, voices, reviewed, history)
        for v, identity in zip(voices, imported(root, voices), strict=True):
            key = v["id"]
            require(identity["referenceSha256"] == reviewed[key],
                    "参考不一致")
            v.update(identity, files=files(root, v, write=True))
        report = root / "quality.json"
        report.write_bytes(encode({v["id"]: v["matrix"] for v in voices}))
        raw = encode(dict(version=1, stage=stage, release=release, minClient=minimum,
                          groups=groups(ids), voices=voices, quality=descriptor(root, report)))
        (root / "catalog.json").write_bytes(raw)
        pin = digest(raw)
        current = check(root, pin)
        if rows:
            selection.match(rows, current["voices"])
        for _, earlier in history:
            compare_releases(earlier, current)
        root.rename(output)
        return pin


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="command", required=True)
    pack = commands.add_parser("build")
    pack.add_argument("source", type=Path)
    pack.add_argument("output", type=Path)
    pack.add_argument("stage", choices=["pilot", "full", "selected"])
    pack.add_argument("release")
    pack.add_argument("minimum")
    verify = commands.add_parser("check")
    verify.add_argument("output", type=Path)
    verify.add_argument("sha256")
    for command in (pack, verify):
        command.add_argument("--selection", nargs=2, metavar=("FILE", "SHA256"))
        command.add_argument("--previous", nargs=2, action="append", default=[],
                             metavar=("DIRECTORY", "SHA256"))
    args = parser.parse_args()
    try:
        if args.command == "build":
            print(build(args.source.resolve(), args.output.absolute(), args.stage,
                        args.release, args.minimum, args.previous, frozen=args.selection))
        else:
            current = check(args.output.resolve(), args.sha256)
            if args.selection:
                require(current["stage"] == "selected", "不是入选发行")
                selection.match(selection.load(*args.selection), current["voices"])
            for folder, pin in args.previous:
                compare_releases(check(Path(folder).resolve(), pin), current)
            print("OK")
    except (ValueError, TypeError, KeyError, OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
