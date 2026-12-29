"""Offline tests for a desktop that only consumes externally built engines."""
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import desktop_release as release
import gpu_components as gpu


class Components(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.pin = gpu.pins()
        self.target = "linux-x86_64"

    def package(self, archive, arch, target, *, extra=False, **changes):
        files = {}
        with zipfile.ZipFile(archive, "w") as bundle:
            for name in gpu.filenames(target, arch):
                path = self.root / name
                path.write_bytes(name.encode())
                bundle.write(path, name)
                files[name] = release.digest(path)
            notices = io.BytesIO()
            with zipfile.ZipFile(notices, "w") as licenses:
                for entry in ("LICENSE", "SOURCE.md", "dependencies.json"):
                    licenses.writestr(entry, entry)
            bundle.writestr("licenses.zip", notices.getvalue())
            info = dict(commit=self.pin["commit"], protocol=self.pin["protocol"], run="42",
                        target=target, arch=arch, nvcc="13.0.2", sha256=files)
            bundle.writestr("component.json", json.dumps(info | changes))
            if extra:
                bundle.writestr("../extra", "")

    def test_fetch_verifies_producer_before_unpacking_both_platforms(self):
        for target in ("linux-x86_64", "windows-x86_64"):
            def run(args, **kwargs):
                self.assertTrue(kwargs["check"])
                self.assertIn("yexiyue/talechime", args)
                if args[1] == "release":
                    self.assertEqual(args[2:4], ["download", "gpu-" + self.pin["commit"]])
                    name = args[args.index("--pattern") + 1]
                    arch = name.split("-sm")[-1].split(".")[0]
                    self.package(Path(args[-1]) / name, arch, target)
                else:
                    self.assertEqual(args[1:3], ["attestation", "verify"])
                    self.assertIn(gpu.WORKFLOW, args)
                    self.assertIn(self.pin["commit"], args)
                    self.assertIn("refs/heads/main", args)
            directory = self.root / target
            with patch.object(subprocess, "run", side_effect=run) as gh:
                gpu.fetch(target, directory)
                self.assertEqual(gh.call_count, 4)
            files, records = gpu.collect(target, directory)
            self.assertEqual(len(files), 4)
            self.assertEqual([entry["arch"] for entry in records], ["86", "120"])
            self.assertTrue(all(p.stat().st_mode & 0o100 for p in files))
            files[0].write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "digest"):
                gpu.collect(target, directory)

    def test_failed_provenance_never_extracts_files(self):
        def run(args, **kwargs):
            if args[1] == "attestation":
                raise subprocess.CalledProcessError(1, args)
        with patch.object(subprocess, "run", side_effect=run), patch.object(gpu, "unpack") as unpack:
            with self.assertRaises(subprocess.CalledProcessError):
                gpu.fetch(self.target, self.root / "gpu")
            unpack.assert_not_called()

    def test_rejects_mismatched_or_partial_engine(self):
        for i, delta in enumerate([dict(extra=True), dict(commit="f"*40), dict(protocol=0), dict(sha256={})]):
            archive = self.root / "input.zip"
            self.package(archive, "86", self.target, **delta)
            with self.assertRaises(ValueError):
                gpu.unpack(archive, self.root / str(i), self.target, "86", self.pin)
        self.assertFalse((self.root / "extra").exists())
        with self.assertRaises(ValueError):
            gpu.collect(self.target, self.root)

    def test_rejects_architectures_from_different_runs(self):
        directory = self.root / "gpu"
        directory.mkdir()
        for i, arch in enumerate(self.pin["arches"]):
            archive = self.root / f"{arch}.zip"
            self.package(archive, arch, self.target, run=str(i + 1))
            gpu.unpack(archive, directory / arch, self.target, arch, self.pin)
        with self.assertRaisesRegex(ValueError, "Mixed GPU build runs"):
            gpu.collect(self.target, directory)

    def test_sdk_must_match_protocol_and_architectures(self):
        src = self.root / "crates/talechime/src/isolated"
        src.mkdir(parents=True)
        (src / "protocol.rs").write_text(f"pub const VERSION: u16 = {self.pin['protocol']};")
        (src / "targets.json").write_text(json.dumps(dict(enumerate(self.pin["arches"]))))
        gpu.check_sdk(self.root)
        (src / "targets.json").write_text('{"8.6": "86"}')
        with self.assertRaisesRegex(ValueError, "incompatible"):
            gpu.check_sdk(self.root)
        (src / "targets.json").write_text(json.dumps(dict(enumerate(self.pin["arches"]))))
        (src / "protocol.rs").write_text("pub const VERSION: u16 = 0;")
        with self.assertRaisesRegex(ValueError, "incompatible"):
            gpu.check_sdk(self.root)

    def test_no_gpu_build_in_desktop(self):
        workflows = release.ROOT / ".github/workflows"
        for path in workflows.glob("desktop-*.yml"):
            content = path.read_text()
            for token in ["setup_cuda.py", "desktop-workers.yml", "prepare-gpu", "gpu_components.py build"]:
                self.assertNotIn(token, content)
        self.assertIn("gpu_components.py fetch", (workflows / "desktop-release.yml").read_text())
        for crate in ["candle-kernels", "cudarc", "cudaforge"]:
            self.assertNotIn(f'name = "{crate}"', (release.TAURI / "Cargo.lock").read_text())
