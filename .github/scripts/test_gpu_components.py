"""Offline GPU producer/consumer and packaging tests."""
import json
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
        item = dict(name=f"gpu-{self.target}-86-{self.key}", id=91, expired=False, workflow_run={"id":123},
                    digest="sha256:" + release.digest(archive))
        def api(endpoint, **kw):
            if endpoint == "artifacts/91/zip":
                kw["stdout"].write(archive.read_bytes())
                return
            response = {"artifacts":[item]} if endpoint.startswith("artifacts?") else self.run
            return subprocess.CompletedProcess([], 0, json.dumps(response))
        def restore(dest):
            return gpu.restore(self.target, "86", self.root / dest, list(gpu.artifacts()))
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

    def test_missing_components_never_trigger_compilation(self):
        with patch.object(gpu, "artifacts", return_value=[]), patch.object(gpu, "build") as build:
            with self.assertRaisesRegex(SystemExit, "prepare-gpu"):
                gpu.fetch(self.target, self.root / "staging")
            build.assert_not_called()

    def test_manual_producer(self):
        run = self.run | dict(event="workflow_dispatch", path=".github/workflows/desktop-delivery-checks.yml")
        self.assertTrue(gpu.trusted(run, self.target, "86", self.key))
        self.assertFalse(gpu.trusted(run | dict(event="push"), self.target, "86", self.key))

    def test_tag_only_packages_and_manual_maintenance(self):
        workflows = release.ROOT / ".github/workflows"
        tag = (workflows / "desktop-release.yml").read_text()
        self.assertIn("gpu_components.py fetch", tag)
        for text in ["desktop-workers.yml", "unittest", "gh release download",
                     "gpu_components.py build", "cloud_release.py verify", "check_linux.sh"]:
            self.assertNotIn(text, tag)
        manual = (workflows / "desktop-delivery-checks.yml").read_text()
        self.assertIn("workflow_dispatch:", manual)
        self.assertIn("uses: ./.github/workflows/desktop-workers.yml", manual)
        self.assertNotIn("push:", manual)
        workers = (workflows / "desktop-workers.yml").read_text()
        self.assertIn("fromJSON(needs.targets.outputs.arches)", workers)
        for workflow in [manual, workers]:
            self.assertNotIn("secrets.", workflow)
            self.assertNotIn("environment:", workflow)
