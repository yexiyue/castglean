"""Resume an identical GitHub archive without downloading or replacing assets."""
import json
import os
from pathlib import Path
import subprocess

from desktop_release import TAG, digest, release_version


def gh(*args):
    return subprocess.check_output(["gh", "release", *args], text=True)


def check_order(rows, tag, prerelease):
    matches = [row for row in rows if row["tagName"] == tag]
    if len(matches) > 1 or (matches and matches[0]["isPrerelease"] != prerelease):
        raise SystemExit("Conflicting GitHub release or channel")
    if not prerelease and (not matches or matches[0]["isDraft"]):
        latest = [row["tagName"] for row in rows if row["isLatest"]]
        if not latest and any(not r["isDraft"] and not r["isPrerelease"] for r in rows):
            raise SystemExit("Cannot determine GitHub Latest")
        for previous in latest:
            if tuple(map(int, tag[1:].split("."))) <= tuple(map(int, previous[1:].split("."))):
                raise SystemExit("New stable version must be newer than Latest")
    return matches[0]["isDraft"] if matches else None


def missing_assets(release, expected, draft, prerelease):
    if (release["isDraft"], release["isPrerelease"]) != (draft, prerelease):
        raise SystemExit("GitHub release state changed")
    missing = dict(expected)
    for asset in release["assets"]:
        name = asset["name"]
        if (asset["state"] != "uploaded" or
                missing.pop(name, None) != (asset["size"], asset["digest"])):
            raise SystemExit(f"Conflicting GitHub asset: {name}")
    if missing and not draft:
        raise SystemExit("Incomplete published archive")
    return sorted(missing)


def archive(root):
    prerelease = "-rc." in release_version()
    rows = json.loads(gh("list", "--limit", "1000", "--json", "tagName,isDraft,isPrerelease,isLatest"))
    draft = check_order(rows, TAG, prerelease)
    if draft is None:
        gh("create", TAG, "--verify-tag", "--draft", "--latest=false",
           "--prerelease=" + str(prerelease).lower(), "--title", "TaleTwill " + TAG,
           "--notes-file", f".github/release-notes/{TAG}.md")
        draft = True

    expected = {p.name: (p.stat().st_size, "sha256:" + digest(p)) for p in root.iterdir()}

    def missing():
        release = json.loads(gh("view", TAG, "--json", "isDraft,isPrerelease,assets"))
        return missing_assets(release, expected, draft, prerelease)

    files = missing()
    if files:
        gh("upload", TAG, *(str(root / name) for name in files))
        if missing():
            raise SystemExit("Incomplete GitHub upload")
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print("draft=" + str(draft).lower(), file=output)
        print("latest=" + str(not prerelease and draft).lower(), file=output)
    with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as env:
        print("CHECKSUMS_SHA256=" + expected["SHA256SUMS"][1].removeprefix("sha256:"), file=env)


if __name__ == "__main__":
    archive(Path("checked"))
