"""Offline checks for the exact WebView handed to the desktop signing jobs."""
from contextlib import chdir, redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("posthog_release", ROOT / "scripts/posthog-release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)
VERSION = "1.2.3-rc.4"
SHA = "a" * 40
CHUNK = "896ce743-87ff-51e2-8e00-433569075a59"


class PostHogRelease(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.enterContext(chdir(folder))
        self.enterContext(patch.dict(os.environ, {
            "GITHUB_ACTIONS": "true", "GITHUB_SHA": SHA, "GITHUB_REF": f"refs/tags/v{VERSION}",
            "VITE_PUBLIC_POSTHOG_KEY": "phc_fixture", "GITHUB_OUTPUT": "output", "RUNNER_TEMP": folder,
        }, clear=True))
        self.log = self.enterContext(redirect_stdout(io.StringIO()))
        Path("package.json").write_text(json.dumps({"name": "taletwill", "version": VERSION}))
        Path("dist/assets").mkdir(parents=True)
        Path("dist/index.html").write_text("WebView")
        self.js = Path("dist/assets/app.js")
        self.js.write_text("original")
        Path("dist/assets/app.js.map").write_text("sources")
        Path("dist/assets/style.css.map").write_text("sources")
        self.info = {"tagName": f"v{VERSION}", "isPrerelease": True, "isDraft": False,
                     "publishedAt": "2026-12-26T12:00:00Z"}
        Path("release.json").write_text(json.dumps(self.info))

    def test_tag_commit_and_tauri_hook(self):
        with patch.object(subprocess, "check_output", return_value=SHA):
            self.assertEqual(release.identity(), (VERSION, SHA))
            for key in ("GITHUB_SHA", "GITHUB_REF"):
                with patch.dict(os.environ, {key: "wrong"}), self.assertRaises(SystemExit):
                    release.identity()
        config = Path("src-tauri/tauri.conf.json")
        config.parent.mkdir()
        config.write_bytes((ROOT / config).read_bytes())
        release.configure()
        build = json.loads(config.read_bytes())["build"]
        self.assertEqual(build["beforeBuildCommand"], "python scripts/posthog-release.py verify")
        self.assertEqual(build["frontendDist"], "../dist")

    def process(self, *args, status="uploaded"):
        self.assertEqual(args[:2], ("error-tracking", "process"))
        self.assertEqual(args[3:], ("--kind", "js", "--release-name", "taletwill",
                                    "--release-version", VERSION))
        js = Path(args[2]) / "assets/app.js"
        self.assertTrue(js.with_suffix(".js.map").is_file())
        js.write_text(f"_posthogChunkIds {CHUNK}")
        return {"dryRun": False, "release": {"name": "taletwill", "version": VERSION, "id": "id"},
                "skipped": [], "injected": [{"chunkId": CHUNK, "path": str(js)}],
                "symbolSets": [{"chunkId": CHUNK, "status": status}]}

    def test_private_token_stops_before_map_upload_or_packaging(self):
        with patch.dict(os.environ, VITE_PUBLIC_POSTHOG_KEY="phx_private"), patch.object(release, "hog") as hog:
            with self.assertRaises(SystemExit):
                release.prepare(VERSION, SHA)
            hog.assert_not_called()
            self.assertFalse(Path("output").exists())

    def test_injected_bytes_only_and_digest(self):
        for status in ("uploaded", "already_present"):
            with self.subTest(status=status), patch.object(
                release, "hog", side_effect=lambda *args: self.process(*args, status=status)
            ):
                Path("dist/assets/app.js.map").write_text("sources")
                release.prepare(VERSION, SHA)
                self.assertIn(CHUNK, self.js.read_text())
                self.assertFalse(list(Path("dist").rglob("*.map")))
        digest = release.digest(VERSION, SHA)
        self.assertIn(f"digest={digest}", Path("output").read_text())
        self.assertNotEqual(release.digest(VERSION, "b" * 40), digest)
        with patch.dict(os.environ, VITE_PUBLIC_POSTHOG_KEY="different"):
            self.assertNotEqual(release.digest(VERSION, SHA), digest)
        self.js.write_text("rebuilt")
        self.assertNotEqual(release.digest(VERSION, SHA), digest)
        self.js.write_text("//# sourceMappingURL=data:application/json;base64,e30=")
        with self.assertRaises(SystemExit):
            release.digest(VERSION, SHA)

    def test_unmapped_runtime_does_not_cancel_upload_for_application_chunks(self):
        runtime = Path("dist/assets/rolldown-runtime-abc.js")
        runtime.write_text("runtime")
        with patch.object(release, "hog", side_effect=self.process):
            release.prepare(VERSION, SHA)
        self.assertIn(CHUNK, self.js.read_text())
        self.assertEqual(runtime.read_text(), "runtime")
        self.assertFalse(list(Path("dist").rglob("*.map")))
        previous = release.digest(VERSION, SHA)
        runtime.write_text("changed")
        self.assertNotEqual(release.digest(VERSION, SHA), previous)

    def test_no_oidc_never_starts_cli_or_ships_maps(self):
        with patch.object(subprocess, "run") as run:
            release.prepare(VERSION, SHA)
            run.assert_not_called()
        self.assertFalse(list(Path("dist").rglob("*.map")))
        self.assertEqual(self.js.read_text(), "original")
        self.assertIn("::warning::", self.log.getvalue())

    def test_incomplete_upload_discards_injected_copy(self):
        with patch.object(release, "hog", side_effect=lambda *args: self.process(*args, status="too_large")):
            release.prepare(VERSION, SHA)
        self.assertFalse(list(Path("dist").rglob("*.map")))
        self.assertEqual(self.js.read_text(), "original")

    def test_invalid_chunk_receipt_does_not_break_packaging(self):
        def malformed(*args):
            result = self.process(*args)
            result["injected"][0]["chunkId"] = None
            result["symbolSets"][0]["chunkId"] = None
            return result

        with patch.object(release, "hog", side_effect=malformed):
            release.prepare(VERSION, SHA)
        self.assertEqual(self.js.read_text(), "original")
        self.assertIn("::warning::", self.log.getvalue())
        self.assertFalse(list(Path("dist").rglob("*.map")))

    def test_published_only_with_readback_and_replay(self):
        for version in (VERSION, "1.2.3"):
            info = dict(self.info, tagName=f"v{version}", isPrerelease=version == VERSION)
            Path("release.json").write_text(json.dumps(info))
            rows = [{"scope": "organization", "content": f"taletwill v{version} ({SHA})"}]

            def api(*args):
                self.assertEqual(args[:2], ("api", "call"))
                payload = json.loads(args[3])
                if args[2] == "annotations-list":
                    self.assertEqual(payload["search"], rows[0]["content"])
                    return {"results": rows, "next": None}
                self.assertEqual(args[2], "annotation-create")
                self.assertEqual(payload, {"content": rows[0]["content"], "scope": "project",
                                           "date_marker": info["publishedAt"]})
                rows.append(payload)
                raise subprocess.TimeoutExpired("hog", 180)

            with patch.object(release, "hog", side_effect=api) as call:
                release.annotate(version, SHA)
                release.annotate(version, SHA)
                self.assertEqual(call.call_count, 4)
                self.assertEqual(len(rows), 2)

    def test_draft_or_unknown_query_never_writes(self):
        with patch.object(release, "hog", return_value={"unexpected": []}) as call:
            with self.assertRaises(KeyError):
                release.annotate(VERSION, SHA)
            self.assertEqual(call.call_count, 1)
            Path("release.json").write_text(json.dumps(dict(self.info, isDraft=True)))
            with self.assertRaises(SystemExit):
                release.annotate(VERSION, SHA)
            self.assertEqual(call.call_count, 1)

    def test_oidc_is_limited_to_validated_jobs(self):
        workflow = (ROOT / ".github/workflows/desktop-release.yml").read_text()
        self.assertEqual(workflow.count("id-token: write"), 2)
        for job, needs in (("frontend", "plan"), ("annotate", "[plan, publish]")):
            block = workflow.split(f"\n  {job}:\n")[1].split("\n\n")[0]
            self.assertIn(f"needs: {needs}", block)
            self.assertIn("environment: desktop-posthog-release", block)
            self.assertIn("id-token: write", block)
            self.assertNotIn("secrets.", block)
        self.assertIn("TALETWILL_WEBVIEW_DIGEST: ${{ needs.frontend.outputs.digest }}", workflow)
