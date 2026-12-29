"""Offline GPU producer/consumer and split release tests."""
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import desktop_release as release
import gpu_components as gpu


class Components(unittest.TestCase):
    target = "linux-x86_64"

    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.sha = gpu.git("rev-parse", "HEAD").decode().strip()
        self.key = gpu.identity(self.target, "86")
        self.directory = self.root / "gpu"
        self.run = dict(id=123, head_sha=self.sha, head_branch="develop", event="push",
                        conclusion="success", head_repository={"full_name": release.REPOSITORY},
                        path=".github/workflows/linux-native.yml")

    def fixture(self, arch):
        folder = self.directory / arch
        folder.mkdir(parents=True)
        files = {}
        for name in gpu.worker_files(self.target, arch):
            path = folder / name
            path.write_text(f".target sm_{arch} {name}")
            files[name] = release.digest(path)
        info = dict(sha256=files, arch=arch, key=gpu.identity(self.target, arch),
                    commit=self.sha, run="123", target=self.target, nvcc="13.0.2")
        release.write_json(folder / "component.json", info)
        return folder

    def test_version_changes_are_neutral_only_for_worker(self):
        for name in gpu.VERSIONS:
            raw = gpu.git("show", f"HEAD:{name}")
            fixed = gpu.neutral(name, raw)
            self.assertNotEqual(fixed, raw)
            bumped = re.sub(gpu.VERSIONS[name], rb'\g<1>1.2.3-rc.1"', raw)
            self.assertEqual(gpu.neutral(name, bumped), fixed)
        with self.assertRaises(ValueError):
            gpu.neutral("src-tauri/Cargo.toml", b"no version")

    def test_platform_arch_and_native_changes_invalidate_key(self):
        self.assertNotEqual(self.key, gpu.identity("windows-x86_64", "86"))
        self.assertNotEqual(self.key, gpu.identity(self.target, "120"))
        with self.assertRaises(ValueError):
            gpu.identity(self.target, "89")
        original = gpu.git
        def different_tree(*args):
            data = original(*args)
            if args[0] == "ls-tree":
                return data + b"100644 blob aaaa\tcrates/changed.rs\0"
            return data
        with patch.object(gpu, "git", different_tree):
            self.assertNotEqual(self.key, gpu.identity(self.target, "86"))

    def test_rejects_untrusted_history(self):
        self.assertTrue(gpu.trusted(self.run, self.target, "86", self.key))
        for delta in [dict(event="pull_request"), dict(head_branch="topic"), dict(conclusion="failure"),
                      dict(head_repository={"full_name": "fork/foo"}), dict(path="untrusted.yml"),
                      dict(head_sha="f"*40)]:
            self.assertFalse(gpu.trusted(self.run | delta, self.target, "86", self.key))
        self.assertFalse(gpu.trusted(self.run, self.target, "86", "unrelated"))

    def test_collection_is_exact_and_restores_linux_executable_bits(self):
        folder = self.fixture("86")
        with self.assertRaises(ValueError):
            gpu.collect(self.target, self.directory)
        self.fixture("120")
        files, records = gpu.collect(self.target, self.directory)
        self.assertEqual(len(files), 4)
        self.assertTrue(all(p.stat().st_mode & 0o100 for p in files))
        self.assertEqual([r["arch"] for r in records], ["86", "120"])
        (folder / "extra").touch()
        with self.assertRaises(ValueError):
            gpu.collect(self.target, self.directory)

    def test_refuses_corruption_and_wrong_ptx_even_with_new_digest(self):
        folder = self.fixture("86")
        binary = folder / gpu.worker_files(self.target, "86")[0]
        binary.write_bytes(b".target sm_120 ")
        with self.assertRaisesRegex(ValueError, "digest"):
            gpu.verify(folder, self.target, "86")
        manifest = folder / "component.json"
        info = release.read_json(manifest)
        info["sha256"][binary.name] = release.digest(binary)
        release.write_json(manifest, info)
        with self.assertRaisesRegex(SystemExit, "sm_86"):
            gpu.verify(folder, self.target, "86")

    def test_restore_only_authenticated_archive_and_producer(self):
        folder = self.fixture("86")
        archive = self.root / "archive.zip"
        with zipfile.ZipFile(archive, "w") as z:
            for path in folder.iterdir():
                z.write(path, "86/" + path.name)
        item = dict(name="component", id=91, expired=False, workflow_run={"id":123},
                    digest="sha256:" + release.digest(archive))
        def api(endpoint, **kw):
            if endpoint == "artifacts/91/zip":
                kw["stdout"].write(archive.read_bytes())
                return
            response = {"artifacts":[item]} if endpoint.startswith("artifacts?") else self.run
            return subprocess.CompletedProcess([], 0, json.dumps(response))
        def restore(dest):
            return gpu.restore(self.target, "86", self.key, "component", self.root / dest)
        with patch.object(gpu, "api", api):
            self.assertTrue(restore("copy"))
            self.assertEqual((folder/"component.json").read_bytes(),
                             (self.root/"copy/component.json").read_bytes())
            item["workflow_run"]["id"] = 456
            with self.assertRaisesRegex(ValueError, "producer"):
                restore("wrong-run")
            item["digest"] = "sha256:" + "0"*64
            with self.assertRaisesRegex(ValueError, "archive digest"):
                restore("corrupt")
            item["expired"] = True
            self.assertFalse(restore("expired"))

    def test_restore_failure_requests_a_clean_rebuild(self):
        path = self.root / "staging"
        def interrupt(*args):
            path.mkdir()
            (path / "partial").touch()
            raise ValueError("bad archive")
        output = self.root / "output"
        with patch.object(gpu, "restore", interrupt), patch.dict(os.environ,
                GITHUB_REPOSITORY=release.REPOSITORY, GITHUB_OUTPUT=str(output)):
            gpu.prepare(self.target, "86", path)
        self.assertIn("hit=false", output.read_text())
        self.assertFalse(path.exists())

    def test_host_bound_to_exact_run_and_webview(self):
        with patch.object(release, "ROOT", self.root), patch.object(release, "TAURI", self.root/"src-tauri"), \
                patch.object(release, "command", return_value=self.sha), \
                patch.dict(os.environ, GITHUB_RUN_ID="123", TALETWILL_WEBVIEW_DIGEST="web",
                           TALETWILL_UPDATE_PUBLIC_KEY="public"):
            incoming = self.root / "cpu/taletwill"
            incoming.parent.mkdir()
            incoming.write_bytes(b"program")
            info = release.host_identity(self.target, incoming)
            release.write_json(incoming.parent/"host.json", info)
            release.restore_host(self.target)
            self.assertEqual(release.host_file(self.target).read_bytes(), b"program")
            for field in ("run", "tag", "webview", "commit", "publicKey", "target", "sha256"):
                release.write_json(incoming.parent/"host.json", info | {field: "changed"})
                with self.assertRaisesRegex(SystemExit, "Wrong CPU"):
                    release.restore_host(self.target)

    def test_no_release_secrets_or_publishing_in_worker_workflow(self):
        workflows = release.ROOT / ".github/workflows"
        content = (workflows / "desktop-workers.yml").read_text()
        self.assertIn("fromJSON(needs.targets.outputs.arches)", content)
        self.assertNotIn("secrets.", content)
        self.assertNotIn("environment:", content)
        for name in gpu.PLATFORMS.values():
            native = (workflows / name).read_text()
            self.assertIn("uses: ./.github/workflows/desktop-workers.yml", native)
            self.assertNotIn("TAURI_SIGNING", native)
            self.assertNotIn("gh release", native)
