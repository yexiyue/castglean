"""Stage only verified release files. Keep the credential out of CDN requests."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

from desktop_release import (
    REPOSITORY, TAG_PATTERN, TARGETS, cloud_channel, cloud_feed, cloud_url, digest, files_by_target,
    read_json, release_version, write_json,
)

PUBLIC = {"darwin-aarch64": "dmg-aarch64", "windows-x86_64": "nsis-x86_64",
          "linux-x86_64": "appimage-x86_64"}
APP_ID = "01MAZYECXWQNW1EQ37CV5AJ0PG"
CDN = "https://cdn.crabnebula.app"
ULID = r"[0-7][0-9A-HJKMNP-TV-Z]{25}"


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def ordering(version):
    match = re.fullmatch(TAG_PATTERN, "v" + version)
    require(match, "Unexpected cloud version")
    return tuple(int(n or 0) for n in match.groups())


def cli(channel, action, *args):
    require(os.environ.get("CN_API_KEY"), "Missing desktop-crabnebula CN_API_KEY")
    command = [Path(os.environ["RUNNER_TEMP"]) / "cn", "release", action, REPOSITORY,
               *args, "--channel", channel, "--no-quality-reports"]
    result = subprocess.run(command, check=True, stdout=subprocess.PIPE, text=True, timeout=900)
    if action in ("list", "draft", "show"):
        return json.loads(result.stdout)


def payload(version):
    """Filename -> (public installer platform, signed updater platform)."""
    files = {}
    for target in TARGETS:
        installer, update = files_by_target(version, target)
        files[installer] = (PUBLIC[target], target if installer == update else None)
        if installer != update:
            files[update] = (None, target)
    files["updater.json"] = (None, None)
    return files


def inventory(release, root, version, notes, *, complete):
    require(release["appId"] == APP_ID and release["version"] == version
            and release["channel"] == cloud_channel(version)
            and release["status"] in ("Draft", "Published") and release["notes"] == notes,
            "Cloud release belongs to another build, channel or application")
    expected = payload(version)
    found = {}
    for asset in release["assets"]:
        name = asset["filename"]
        require(name in expected and name not in found, "Unexpected or duplicate cloud asset")
        public, update = expected[name]
        require((asset["publicPlatform"], asset["updatePlatform"]) == (public, update)
                and int(asset["size"]) == (root / name).stat().st_size
                and re.fullmatch(ULID, asset["id"]), f"Conflicting cloud asset: {name}")
        if update:
            require((asset["signature"] or "").strip() == (root / (name + ".sig")).read_text().strip(),
                    f"Wrong cloud signature: {name}")
        found[name] = asset["id"]
    require(len(set(found.values())) == len(found), "Duplicate cloud asset ID")
    if complete or release["status"] == "Published":
        require(found.keys() == expected.keys(), "Incomplete cloud release")
    return found


def reconcile(root, version, stage_file, *, publish):
    channel = cloud_channel(version)
    checksum = digest(root / "SHA256SUMS")
    require(checksum == os.environ["CHECKSUMS_SHA256"], "Changed archive")
    feed = read_json(root / "updater.json")
    require(feed["version"] == version and feed == cloud_feed(root, version), "Inconsistent cloud feed")
    notes = feed["notes"] + f"\n\nSHA256SUMS: {checksum}"
    rows = cli(channel, "list", "--format", "json", "--limit", "100")
    # The CLI limits list queries. Fail closed rather than silently skipping a
    # published head buried under drafts.
    if len(rows) == 100:
        heads = cli(channel, "list", "--format", "json", "--status", "published", "--limit", "1")
        for head in heads:
            require(any(row["id"] == head["id"] for row in rows), "Cloud head outside history window")
    matches = []
    for row in rows:
        require(row["channel"] == channel and cloud_channel(row["version"]) == channel,
                "Unexpected release channel")
        if row["status"] == "Published":
            require(ordering(row["version"]) <= ordering(version), "Refusing to roll back cloud")
        if row["version"] == version:
            matches.append(row)
    require(len(matches) <= 1, "Ambiguous cloud version")
    if not matches:
        require(not publish, "Staged release disappeared")
        matches.append(cli(channel, "draft", version, "--notes", notes))
    release_id = matches[0]["id"]
    require(re.fullmatch(ULID, release_id), "Invalid release ID")

    def inspect(complete):
        release = cli(channel, "show", release_id)
        require(release["id"] == release_id, "Cloud release changed")
        assets = inventory(release, root, version, notes, complete=complete)
        return release["status"], {"release": release_id, "assets": assets}

    status, current = inspect(publish)
    if not publish:
        for name, (public, update) in payload(version).items():
            if name in current["assets"]:
                continue
            args = ["--file", root / name]
            if public:
                args.extend(["--public-platform", public])
            if update:
                args.extend(["--update-platform", update, "--signature", root / (name + ".sig")])
            cli(channel, "upload", release_id, *args)
        _, staged = inspect(True)
        write_json(stage_file, staged)
    else:
        staged = read_json(stage_file)
        require(current == staged, "Cloud assets changed after staging")
        if status == "Draft":
            cli(channel, "publish", release_id)
        status, current = inspect(True)
        require(status == "Published" and current == staged, "Cloud publication not confirmed")
    print(f"{channel} {version} {release_id}: {'published' if publish else 'staged'}")


def download(url, path):
    result = subprocess.run([
        "curl", "--fail", "--silent", "--show-error", "--location", "--proto", "=https",
        "--connect-timeout", "15", "--max-time", "600", "--write-out", "%{url_effective}",
        "--output", path, url,
    ], check=True, capture_output=True, text=True)
    return result.stdout.partition("?")[0]


def verify(root, version, staged):
    channel = cloud_channel(version)
    feed = read_json(root / "updater.json")
    with tempfile.TemporaryDirectory() as temp:
        path = Path(temp) / "response"
        for name, (_, target) in payload(version).items():
            url = cloud_url(version, name)
            expected = f"{CDN}/asset/{staged['assets'][name]}"
            actual = download(url, path)
            if actual != expected or digest(path) != digest(root / name):
                raise ValueError(f"Unexpected CDN bytes or destination for {name}")
            if target:
                download(f"{CDN}/update/{REPOSITORY}/{target}/0.0.0?channel={channel}", path)
                info = read_json(path)
                if (info.get("version") != version
                        or info.get("signature", "").strip() != feed["platforms"][target]["signature"]
                        or info.get("url", "").partition("?")[0] != expected):
                    raise ValueError(f"Wrong native update response for {target}")
            print(f"Verified {channel} {name}")


if __name__ == "__main__":
    mode, = sys.argv[1:]
    version = release_version()
    root = Path("checked")
    stage_file = Path(os.environ["RUNNER_TEMP"]) / "cloud-stage.json"
    if mode in ("stage", "publish"):
        reconcile(root, version, stage_file, publish=mode == "publish")
    elif mode == "verify":
        for attempt in range(5):
            try:
                staged = read_json(stage_file)
                verify(root, version, staged)
                break
            except (ValueError, subprocess.CalledProcessError) as error:
                if attempt == 4:
                    raise
                print(f"CDN not ready: {error}")
                time.sleep(10)
    else:
        raise SystemExit("Expected stage, publish or verify")
    if mode in ("publish", "verify"):
        staged = read_json(stage_file)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            print(f"### CrabNebula · {cloud_channel(version)} · {version}", file=summary)
            print(f"Published release `{staged['release']}`", file=summary)
            for name, asset_id in staged["assets"].items():
                print(f"- [{name}]({CDN}/asset/{asset_id})", file=summary)
