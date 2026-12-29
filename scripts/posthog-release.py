"""Release-only PostHog integration. Run from the TaleTwill checkout."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

APP = "taletwill"
HOST = "https://us.posthog.com"
PROJECT = "844644"
DIST = Path("dist")
CHUNK_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", re.I)
HOG = ["npx", "--yes", "hog@1.3.4", "--no-telemetry", "--output", "json"]


def identity():
    package = json.loads(Path("package.json").read_bytes())
    version = package["version"]
    commit = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
    if (package["name"] != APP or os.environ["GITHUB_REF"] != f"refs/tags/v{version}"
            or commit != os.environ["GITHUB_SHA"]):
        raise SystemExit("WebView release identity mismatch")
    return version, commit


def hog(*args):
    # GitHub workload identity only. Never print raw responses, annotation text or auth errors.
    if not all(os.environ.get(key) for key in (
        "ACTIONS_ID_TOKEN_REQUEST_URL", "ACTIONS_ID_TOKEN_REQUEST_TOKEN"
    )):
        raise RuntimeError("OIDC unavailable")
    result = subprocess.run(
        [*HOG, *args], stdin=subprocess.DEVNULL, capture_output=True, timeout=180, check=True,
        env={**os.environ, "HOG_HOST": HOST, "HOG_PROJECT_ID": PROJECT},
    )
    return json.loads(result.stdout)


def digest(version, commit):
    # Include the public client settings to reject environment-specific overrides on either OS.
    inputs = [APP, version, commit, HOST, PROJECT, os.getenv("VITE_PUBLIC_POSTHOG_KEY", ""),
              os.getenv("VITE_PUBLIC_POSTHOG_HOST", "")]
    if not (DIST / "index.html").is_file() or not any(DIST.rglob("*.js")):
        raise SystemExit("Missing WebView build")
    files = {}
    for path in DIST.rglob("*"):
        if path.is_symlink() or path.name.lower().endswith(".map"):
            raise SystemExit("Unsafe WebView asset")
        if path.is_file():
            data = path.read_bytes()
            if path.suffix.lower() in (".js", ".mjs", ".css", ".html") and re.search(
                rb"(?:/\*[#@]|//[#@])\s*sourceMappingURL\s*=", data
            ):
                raise SystemExit("Unexpected WebView source map reference")
            files[path.relative_to(DIST).as_posix()] = hashlib.sha256(data).hexdigest()
    return hashlib.sha256(json.dumps([inputs, files], sort_keys=True).encode()).hexdigest()


def process_maps(work, bundles, version):
    result = hog("error-tracking", "process", str(work), "--kind", "js",
                 "--release-name", APP, "--release-version", version)
    release = result["release"]
    if (result["dryRun"] or result["skipped"] or not release["id"]
            or release["name"] != APP or release["version"] != version):
        raise ValueError("Unexpected source map release")

    uploaded = {item["chunkId"] for item in result["symbolSets"]
                if item["status"] in ("uploaded", "already_present")}
    injected = {Path(item["path"]).resolve(): item["chunkId"] for item in result["injected"]}
    if len(injected) != len(bundles) or set(injected.values()) != uploaded:
        raise ValueError("Incomplete source map upload")
    for js in bundles:
        path = work / js
        chunk_id = injected[path.resolve()]
        if not isinstance(chunk_id, str) or not CHUNK_ID.fullmatch(chunk_id):
            raise ValueError("Invalid chunk ID")
        data = path.read_bytes()
        if b"_posthogChunkIds" not in data or chunk_id.encode() not in data:
            raise ValueError("Missing chunk ID")


def prepare(version, commit):
    key = os.getenv("VITE_PUBLIC_POSTHOG_KEY", "").strip()
    if key and not re.fullmatch(r"phc_[A-Za-z0-9_]+", key):
        raise SystemExit("Refusing to package a non-project PostHog key")
    # Process a copy so even an interrupted inject never leaves half-patched JS in dist.
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        # Rolldown also emits a runtime helper with no original source or map.
        # Leave such assets untouched. The distribution digest still covers them.
        bundles = [path.relative_to(DIST) for path in DIST.rglob("*.js")
                   if path.with_suffix(".js.map").is_file()]
        try:
            if not bundles or not key:
                raise RuntimeError("No client configuration or bundles")
            for js in bundles:
                (work / js).parent.mkdir(parents=True, exist_ok=True)
                for path in (js, js.with_suffix(".js.map")):
                    if (DIST / path).is_symlink():
                        raise SystemExit("Refusing to upload linked assets")
                    shutil.copyfile(DIST / path, work / path)
            process_maps(work, bundles, version)
        except (OSError, subprocess.SubprocessError, RuntimeError, ValueError, KeyError, TypeError):
            print("::warning::PostHog map processing unavailable or incomplete. Using original JS.")
        else:
            for js in bundles:
                shutil.copyfile(work / js, DIST / js)
            print(f"PostHog processed {len(bundles)} bundles for {APP}@{version} ({commit})")
        finally:
            for path in DIST.rglob("*.map"):
                path.unlink()
    with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        print(f"digest={digest(version, commit)}", file=output)


def configure():
    # Only in the disposable signing checkout. Keep the Tauri hook as the final gate.
    config = Path("src-tauri/tauri.conf.json")
    settings = json.loads(config.read_bytes())
    build = settings["build"]
    if (os.getenv("GITHUB_ACTIONS") != "true" or build["beforeBuildCommand"] != "pnpm build"
            or build["frontendDist"] != "../dist"):
        raise SystemExit("Unexpected Tauri release configuration")
    build["beforeBuildCommand"] = "python scripts/posthog-release.py verify"
    config.write_text(json.dumps(settings, ensure_ascii=False), encoding="utf-8")


def find_annotation(content):
    # Search is a substring match. Check exact project scope and content before skipping.
    for offset in range(0, 1000, 100):
        page = hog("api", "call", "annotations-list",
                   json.dumps({"search": content, "limit": 100, "offset": offset}))
        rows = page["results"] if isinstance(page, dict) else page
        if not isinstance(rows, list):
            raise ValueError("Unexpected annotation response")
        for row in rows:
            if row["scope"] == "project" and row["content"] == content and not row.get("deleted"):
                return True
        if not (isinstance(page, dict) and page.get("next")) and len(rows) < 100:
            return False
    raise RuntimeError("Incomplete annotation search")


def annotate(version, commit):
    info = json.loads((Path(os.environ["RUNNER_TEMP"]) / "release.json").read_bytes())
    if (info["tagName"] != f"v{version}" or info["isDraft"] is not False
            or info["isPrerelease"] != ("-rc." in version) or not info["publishedAt"]):
        raise SystemExit("Expected the published release for this tag")
    content = f"{APP} v{version} ({commit})"
    if find_annotation(content):
        print("PostHog project annotation already exists")
        return
    try:
        hog("api", "call", "annotation-create", json.dumps({
            "content": content, "scope": "project", "date_marker": info["publishedAt"],
        }))
    except (OSError, subprocess.SubprocessError, ValueError):
        # A timeout can follow a successful write. Read back, never blindly retry.
        pass
    if not find_annotation(content):
        raise RuntimeError("Annotation not confirmed")
    print(f"Verified PostHog project annotation for {content}")


if __name__ == "__main__":
    action, = sys.argv[1:]
    release = identity()
    if action == "prepare":
        prepare(*release)
    elif action == "configure":
        configure()
    elif action == "verify":
        if digest(*release) != os.environ["TALETWILL_WEBVIEW_DIGEST"]:
            raise SystemExit("WebView files or public PostHog settings changed before packaging")
    elif action == "annotate":
        try:
            annotate(*release)
        except (OSError, subprocess.SubprocessError, RuntimeError, ValueError, KeyError, TypeError):
            print("::warning::PostHog annotation could not be confirmed. Check OIDC and rerun after review.")
    else:
        raise SystemExit("Unknown release action")
