"""Exercise distribution policy without contacting GitHub or accessing signing keys."""
import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import tomllib
import unittest
from unittest.mock import patch
import zipfile

import desktop_release as release
import setup_cuda


class StopBeforeBuild(Exception):
    pass


class DevelopmentConfig(unittest.TestCase):
    def test_cuda_toolchain_selects_matching_cudnn_archive(self):
        target = "windows-x86_64"
        pins = Path(__file__).resolve().parents[1] / "desktop-build.json"
        versions = release.read_json(pins)
        def download(url, destination, checksum):
            if destination.name == "manifest.json":
                manifest = {"cuda_nvcc": {target: {"relative_path": "cuda.zip", "sha256": "cuda"}}}
                destination.write_text(json.dumps(manifest))
            elif destination.name == "cudnn.json":
                self.assertEqual(url, setup_cuda.CUDNN_BASE + f"redistrib_{versions['cudnn']}.json")
                self.assertEqual(checksum, versions["cudnn_manifest_sha256"])
                packages = {"cuda13": {"relative_path": "cuda13.zip", "sha256": "cudnn13"},
                            "cuda12": {"relative_path": "cuda12.zip", "sha256": "cudnn12"}}
                destination.write_text(json.dumps({"cudnn": {target: packages}}))
            else:
                with zipfile.ZipFile(destination, "w") as archive:
                    if destination.name == "cudnn":
                        self.assertEqual((url, checksum), (setup_cuda.CUDNN_BASE + "cuda13.zip", "cudnn13"))
                        archive.writestr("archive/lib/x64/cudnn.lib", b"cudnn")
                    else:
                        archive.writestr("archive/bin/nvcc.exe", b"")
                        archive.writestr("archive/include/cuda.h", b"")
                        for name in ("cuda", "cudart", "cublas", "cublasLt", "curand", "nvrtc"):
                            archive.writestr(f"archive/lib/x64/{name}.lib", b"")
            return destination

        with TemporaryDirectory() as temp:
            env = {"RUNNER_TEMP": temp, "GITHUB_ENV": str(Path(temp)/"env"),
                   "GITHUB_PATH": str(Path(temp)/"path")}
            with (patch.dict(os.environ, env), patch.object(setup_cuda.sys, "platform", "win32"),
                  patch.object(setup_cuda, "COMPONENTS", ("cuda_nvcc",)),
                  patch.object(setup_cuda, "download", download), patch.object(subprocess, "run"),
                  patch.object(subprocess, "check_output", return_value="RuntimeLibrary=MD_DynamicRelease")):
                setup_cuda.setup(pins)
            root = Path(temp) / f"taletwill-cuda-{versions['cuda']}"
            self.assertEqual((root / "lib/x64/cudnn.lib").read_bytes(), b"cudnn")

    def test_worker_targets_are_distinct_and_checked(self):
        with TemporaryDirectory() as temp, patch.object(release, "TAURI", Path(temp)):
            built = Path(temp)/"target/linux/release/taletwill-cuda-worker"
            built.parent.mkdir(parents=True)
            def compile_worker(*args, env):
                built.write_text(".target sm_" + env["CUDA_COMPUTE_CAP"] + " " + args[-1])
            with patch.object(release, "command", side_effect=compile_worker):
                workers = [p for cap in release.cuda_targets()
                           for p in release.build_cuda_workers(Path(temp), "linux", {}, cap)]
                self.assertEqual({w.name: w.read_text() for w in workers}, {
                    f"taletwill-{kind}-worker-{cap}": f".target sm_{cap} {kind}-worker"
                    for kind in ("cuda", "cudnn") for cap in ("86", "120")
                })
            with patch.object(release, "command"), self.assertRaisesRegex(SystemExit, "sm_86"):
                release.build_cuda_workers(Path(temp), "linux", {}, "86")

    def test_windows_cuda_imports_are_confined_to_workers(self):
        host = Path("taletwill.exe")
        worker = Path("taletwill-cuda-worker-86.exe")
        libs = {"nvcuda.dll", "cudart64_13.dll"}
        with patch.object(release, "command", return_value="  nvcuda.dll\n  cudart64_13.dll\n"):
            release.validate_windows_imports(worker, libs)
            with self.assertRaisesRegex(SystemExit, "Unexpected CUDA import"):
                release.validate_windows_imports(host)
        with patch.object(release, "command", return_value="  cudnn64_9.dll\n"):
            with self.assertRaisesRegex(SystemExit, "Unexpected cuDNN"):
                release.validate_windows_imports(worker, libs)
            release.validate_windows_imports(worker, libs, cudnn=True)
        with patch.object(release, "command", return_value="  cublas64_12.dll\n"):
            with self.assertRaisesRegex(SystemExit, "Missing cuDNN"):
                release.validate_windows_imports(worker, libs, cudnn=True)
            with self.assertRaisesRegex(SystemExit, "cublas64_12.dll"):
                release.validate_windows_imports(worker, libs)

    def test_brand_and_installer_icons_keep_application_identity(self):
        base = release.read_json(release.TAURI / "tauri.conf.json")
        self.assertEqual(base["productName"], "TaleTwill")
        self.assertEqual(base["identifier"], "com.yexiyue.castglean")
        for platform in ("macos", "windows"):
            config = release.read_json(release.TAURI / f"tauri.{platform}.conf.json")
            self.assertEqual(config["app"]["windows"][0]["title"], base["productName"])
        for path in base["bundle"]["icon"]:
            self.assertTrue((release.TAURI / path).is_file(), path)
        windows = release.read_json(release.TAURI / "tauri.windows.conf.json")["bundle"]["windows"]
        self.assertNotIn("certificateThumbprint", windows)
        nsis = windows["nsis"]
        self.assertEqual(nsis["installMode"], "currentUser")
        self.assertIn(nsis["installerIcon"], base["bundle"]["icon"])
        self.assertTrue(nsis["installerIcon"].endswith(".ico"))
        self.assertEqual(nsis["uninstallerIcon"], nsis["installerIcon"])

    def test_release_template_covers_the_installed_targets(self):
        template = (release.ROOT / ".github/release-notes/TEMPLATE.md").read_text(encoding="utf-8")
        display = release.update_display(template, {})
        self.assertEqual(set(display["notices"]), set(release.TARGETS))

    def test_debug_bridge_is_opt_in(self):
        cargo = tomllib.loads((release.TAURI / "Cargo.toml").read_text(encoding="utf-8"))
        self.assertTrue(cargo["dependencies"]["tauri-plugin-mcp-bridge"]["optional"])
        self.assertEqual(cargo["features"]["mcp-development"], ["dep:tauri-plugin-mcp-bridge"])
        for feature in ("default", "cuda-worker", "cudnn-worker"):
            self.assertNotIn("mcp-development", cargo["features"].get(feature, []))

        for name in ("tauri.conf.json", "tauri.macos.conf.json", "tauri.windows.conf.json"):
            config = release.read_json(release.TAURI / name)
            self.assertFalse(config.get("app", {}).get("withGlobalTauri", False), name)
            self.assertNotIn("mcp-development", config.get("build", {}).get("features", []), name)
        for path in (release.TAURI / "capabilities").glob("*.json"):
            self.assertNotIn("mcp-bridge:", path.read_text(encoding="utf-8"), path.name)

        dev = release.read_json(release.TAURI / "tauri.mcp.conf.json")
        self.assertIn("mcp-development", dev["build"]["features"])
        self.assertTrue(dev["app"]["withGlobalTauri"])
        capabilities = dev["app"]["security"]["capabilities"]
        self.assertIn("default", capabilities)
        self.assertIn("windows-frame", capabilities)
        self.assertTrue(any(
            isinstance(c, dict) and "mcp-bridge:default" in c["permissions"]
            for c in capabilities
        ))


class DesktopPolicy(unittest.TestCase):
    def test_reject_invalid_tags(self):
        for tag in ("v0.1.0b", "0.1.0", "v0.1.0-rc.0", "v0.1.0\n", ""):
            with self.assertRaises(SystemExit):
                with patch.object(release, "TAG", tag):
                    release.release_version()

    def setUp(self):
        self.stable = base64.b64encode(b"first-test-public").decode()
        self.candidate = base64.b64encode(b"second-test-public").decode()
        self.enterContext(patch.object(release, "read_json", return_value={
            "stable_update_public_key_sha256": hashlib.sha256(self.stable.encode()).hexdigest(),
        }))

    def test_cannot_cross_update_channels(self):
        for tag, allowed, denied in [
            ("v0.1.0", self.stable, self.candidate),
            ("v0.2.0", self.stable, self.candidate),
            ("v0.2.1", self.stable, self.candidate),
            ("v0.3.0", self.stable, self.candidate),
            ("v0.1.0-rc.1", self.candidate, self.stable),
            ("v0.1.1", self.stable, self.candidate),
        ]:
            release.check_update_key(tag, allowed)
            for invalid in (denied, ""):
                with self.assertRaises(SystemExit):
                    release.check_update_key(tag, invalid)

    def config(self, tag, target, omit=None, host_only=False):
        env = dict(TAURI_SIGNING_PRIVATE_KEY="fake", TAURI_SIGNING_PRIVATE_KEY_PASSWORD="fake",
                   TALETWILL_UPDATE_PUBLIC_KEY=self.candidate if "-rc." in tag else self.stable,
                   APPLE_CERTIFICATE="")
        if omit:
            env.pop(omit)
        with TemporaryDirectory() as temp, patch.dict(os.environ, env, clear=True), \
                patch.object(release, "TAURI", Path(temp)), patch.object(release, "TAG", tag), \
                patch.object(release, "release_version", return_value=tag[1:]), \
                patch.object(release, "restore_host"), patch("gpu_components.collect", return_value=(
                    [Path(f"{k}-worker-{cap}") for k in ("cuda", "cudnn") for cap in ("86", "120")], [])) as worker, \
                patch.object(release, "command", side_effect=StopBeforeBuild) as command:
            with self.assertRaises(StopBeforeBuild):
                release.build(target, Path(temp)/"dist", host_only=host_only)
            config = Path(temp)/"target/desktop-release-config"/(target+".json")
            args = command.call_args.args
            if host_only:
                worker.assert_not_called()
                self.assertIn("--no-bundle", args)
                self.assertEqual(args[2], "build")
                self.assertIn("--locked", args)
            elif not target.startswith("darwin"):
                worker.assert_called_once()
                self.assertEqual(args[2], "bundle")
                self.assertNotIn("--locked", args)
            else:
                worker.assert_not_called()
                self.assertEqual(args[2], "build")
            return json.loads(config.read_bytes()), command.call_args.kwargs["env"]

    def test_host_build_uses_identical_update_settings_without_private_key(self):
        for target in ("linux-x86_64", "windows-x86_64"):
            for tag in ("v0.3.5", "v0.3.5-rc.1"):
                host, _ = self.config(tag, target, omit="TAURI_SIGNING_PRIVATE_KEY", host_only=True)
                package, _ = self.config(tag, target)
                self.assertEqual(host["plugins"], package["plugins"])
                self.assertEqual(host.get("identifier"), package.get("identifier"))

    def test_all_stable_releases_keep_identity_feed_and_signed_version(self):
        for tag in ("v0.1.0", "v0.2.0", "v0.2.1", "v0.3.0", "v1.2.3"):
            for target in release.TARGETS:
                with self.subTest(tag=tag, target=target):
                    self.check_stable_config(tag, target)

    def check_stable_config(self, tag, target):
        config, env = self.config(tag, target)
        self.assertNotIn("identifier", config)
        self.assertNotIn("productName", config)
        self.assertNotIn("APPLE_CERTIFICATE", env)
        self.assertEqual(env["TALETWILL_UPDATE_CHANNEL"], "stable")
        self.assertTrue(config["bundle"]["createUpdaterArtifacts"])
        if target.startswith("darwin"):
            self.assertEqual(config["bundle"]["macOS"]["signingIdentity"], "-")
        else:
            self.assertNotIn("windows", config["bundle"])  # Use the platform NSIS settings.
        updater = config["plugins"]["updater"]
        self.assertEqual(updater["pubkey"], self.stable)
        self.assertTrue(updater["requireSignedVersion"])
        self.assertEqual(updater["endpoints"], [
            "https://cdn.crabnebula.app/download/yexiyue/taletwill/latest/updater.json?channel=stable"
        ])

    def test_windows_includes_all_workers_without_private_dlls(self):
        config, _ = self.config("v0.3.1", "windows-x86_64")
        resources = config["bundle"]["resources"]
        for kind in ("cuda", "cudnn"):
            for cap in ("86", "120"):
                name = f"{kind}-worker-{cap}"
                self.assertEqual(resources[name], f"engine/{name}")
        self.assertFalse(any(name.lower().endswith(".dll") for name in resources.values()))

    def test_linux_keeps_optional_cuda_outside_the_host_library_scan(self):
        config, env = self.config("v0.3.1", "linux-x86_64")
        self.assertEqual(config["bundle"]["linux"]["appimage"]["files"],
                         {f"/usr/libexec/taletwill/{k}-worker-{cap}": f"{k}-worker-{cap}"
                          for k in ("cuda", "cudnn") for cap in ("86", "120")})
        self.assertNotIn("cuda-worker-86", config["bundle"]["resources"])
        self.assertEqual(env["NO_STRIP"], "true")

    def test_candidate_has_separate_identity_and_feed(self):
        candidate, env = self.config("v0.1.0-rc.16", "darwin-aarch64")
        self.assertEqual(candidate["identifier"], "com.yexiyue.castglean.rc")
        self.assertEqual(env["TALETWILL_UPDATE_CHANNEL"], "candidate")
        self.assertEqual(candidate["plugins"]["updater"]["endpoints"], [
            "https://cdn.crabnebula.app/download/yexiyue/taletwill/latest/updater.json?channel=candidate"
        ])

    def test_missing_secrets_and_wrong_signed_version_fail_closed(self):
        for missing in ("TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"):
            with self.assertRaises(SystemExit):
                self.config("v0.1.0", "darwin-aarch64", omit=missing)
        signature = base64.b64encode(b"trusted comment: dummy\tversion:0.1.0-rc.16").decode()
        with self.assertRaisesRegex(SystemExit, "Missing signed version"):
            release.verify_update(Path("package"), signature, self.stable, "0.1.0")


class ReleaseAssets(unittest.TestCase):
    """Exercise the handoff between isolated build jobs and the public feed."""

    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        self.inbox, self.out = root / "in", root / "out"
        self.key = base64.b64encode(b"fixture updater").decode()
        self.enterContext(patch.object(release, "ROOT", root))
        self.enterContext(patch.object(release, "TAG", "v0.1.0"))
        self.enterContext(patch.object(release, "release_version", return_value="0.1.0"))
        self.enterContext(patch.dict(os.environ, GITHUB_RUN_ID="42"))
        self.enterContext(patch.object(release, "command", side_effect=lambda *args, **kw:
                                      "a"*40 if args[1] == "rev-parse" else "2026-12-20T00:00:00Z"))
        self.verify = self.enterContext(patch.object(release, "verify_update"))
        notes = root / ".github/release-notes"
        notes.mkdir(parents=True)
        (notes / "v0.1.0.md").write_text("Summary\n\nDetails")
        (notes / "THIRD-PARTY.md").write_text("Notice")
        (root / "LICENSE").write_text("License")
        release.write_json(root / ".github/desktop-build.json", {
            "talechime": "b"*40,
            "stable_update_public_key_sha256": hashlib.sha256(self.key.encode()).hexdigest(),
        })
        for target, platform in release.TARGETS.items():
            staging = self.inbox / target
            staging.mkdir(parents=True)
            installer, update = release.files_by_target("0.1.0", target)
            files = {installer, update, update+".sig"}
            for name in files:
                (staging / name).write_text(name)
            release.write_json(staging / "target.json", {
                "tag": "v0.1.0", "commit": "a"*40, "run": "42", "talechime": "b"*40,
                "target": target, "platform": platform, "platformCertificateRequired": False,
                "updaterPublicKey": self.key,
                "sha256": {name: release.digest(staging / name) for name in files},
            })

    def test_draft_has_exact_assets_and_all_update_signatures(self):
        release.assemble(self.inbox, self.out)
        self.assertEqual(self.verify.call_count, len(release.TARGETS))
        feed = release.read_json(self.out / "taletwill.json")
        cloud = release.read_json(self.out / "updater.json")
        for target, entry in cloud["platforms"].items():
            name = release.files_by_target("0.1.0", target)[1]
            self.assertEqual(entry["url"], release.cloud_url("0.1.0", name))
            self.assertEqual(entry["signature"], feed["platforms"][target]["signature"])
        self.assertEqual(cloud["castglean"], feed["castglean"])
        self.assertEqual(feed["notes"], "Summary")
        self.assertEqual(set(feed["platforms"]), set(release.TARGETS))
        sums = (self.out / "SHA256SUMS").read_text().splitlines()
        self.assertEqual({p.name for p in self.out.iterdir()}, {
            "TaleTwill_0.1.0_aarch64.dmg",
            "TaleTwill_0.1.0_aarch64.app.tar.gz", "TaleTwill_0.1.0_aarch64.app.tar.gz.sig",
            "TaleTwill_0.1.0_amd64.AppImage", "TaleTwill_0.1.0_amd64.AppImage.sig",
            "TaleTwill_0.1.0_x64-setup.exe", "TaleTwill_0.1.0_x64-setup.exe.sig",
            "taletwill.json", "updater.json", "build-manifest.json", "SHA256SUMS",
            "TaleTwill-LICENSE.txt", "THIRD-PARTY.md",
        })
        self.assertEqual(sums, [f"{release.digest(p)}  {p.name}" for p in sorted(self.out.iterdir())
                                if p.name != "SHA256SUMS"])

    def test_display_uses_localized_notes_and_exact_archive_sizes(self):
        notes = release.ROOT / ".github/release-notes/v0.1.0.md"
        info = {"highlights": {"zh": ["连播"], "en": ["Queue"]},
                "notices": {target: {"zh": "备份", "en": "Back up"} for target in release.TARGETS}}
        import json
        notes.write_text("Summary\n\n<!-- taletwill-update " + json.dumps(info) + " -->")
        release.assemble(self.inbox, self.out)
        feed = release.read_json(self.out / "taletwill.json")
        cloud = release.read_json(self.out / "updater.json")
        self.assertEqual(cloud["castglean"], feed["castglean"])
        self.assertEqual(feed["notes"], "Summary")
        self.assertEqual(feed["castglean"]["highlights"], info["highlights"])
        for target in release.TARGETS:
            name = release.files_by_target("0.1.0", target)[1]
            self.assertEqual(feed["castglean"]["size_bytes"][target], len(name))
            self.assertEqual(feed["platforms"][target]["signature"], name + ".sig")
        del info["notices"]["darwin-aarch64"]["en"]
        with self.assertRaises(SystemExit):
            release.update_display("<!-- taletwill-update " + json.dumps(info) + " -->", {})

    def test_wrong_build_id_or_platform_never_assembles(self):
        path = self.inbox / "darwin-aarch64/target.json"
        manifest = release.read_json(path)
        for field, value in [
            ("commit", "c"*40), ("talechime", "d"*40), ("run", "99"), ("tag", "v0.1.1"),
            ("target", "windows-x86_64"), ("platform", release.TARGETS["windows-x86_64"]),
            ("platformCertificateRequired", True),
        ]:
            with self.subTest(field=field), self.assertRaises(SystemExit):
                release.write_json(path, {**manifest, field: value})
                release.assemble(self.inbox, self.out / field)

    def test_incomplete_or_changed_assets_fail_before_publication(self):
        directory = self.inbox / "windows-x86_64"
        package, _ = release.files_by_target("0.1.0", directory.name)
        (directory / package).write_bytes(b"changed installer")
        with self.assertRaisesRegex(SystemExit, "Invalid or duplicate"):
            release.assemble(self.inbox, self.out / "changed")
        (directory / package).unlink()
        with self.assertRaisesRegex(SystemExit, "Unexpected manifest files"):
            release.assemble(self.inbox, self.out / "missing")

    def test_invalid_update_signature_aborts_assembly(self):
        self.verify.side_effect = subprocess.CalledProcessError(1, "minisign")
        with self.assertRaises(subprocess.CalledProcessError):
            release.assemble(self.inbox, self.out)
        self.assertFalse((self.out / "SHA256SUMS").exists())

    def test_rejects_alternate_download_origins_versions_and_signatures(self):
        release.assemble(self.inbox, self.out)
        path = self.out / "taletwill.json"
        feed = release.read_json(path)
        platform = feed["platforms"]["windows-x86_64"]
        url = platform["url"]
        for field, value in (
            ("url", url.replace("https:", "http:")),
            ("url", url.replace("github.com", "example.invalid")),
            ("url", url.replace("v0.1.0", "v0.1.1")),
            ("url", feed["platforms"]["darwin-aarch64"]["url"]),
            ("signature", "different"),
        ):
            with self.subTest(value=value), self.assertRaises(SystemExit):
                release.write_json(path, {**feed, "platforms": {
                    **feed["platforms"], "windows-x86_64": {**platform, field: value},
                }})
                release.verify_feed(self.out, "0.1.0", self.key)


@unittest.skipUnless(shutil.which("minisign"), "Requires the release verifier")
class SignedUpdate(unittest.TestCase):
    def test_verifier_accepts_original_and_rejects_different_bytes(self):
        with TemporaryDirectory() as temp:
            package = Path(temp) / "demo"
            signature_path = Path(temp) / "updater.sig"
            public, secret = Path(temp) / "sample.pub", Path(temp) / "sample.key"
            package.write_bytes(b"example")
            subprocess.run(["minisign", "-G", "-W", "-s", secret, "-p", public],
                           check=True, capture_output=True)
            subprocess.run(["minisign", "-S", "-s", secret, "-t", "test\tversion:0.1.0",
                            "-x", signature_path, "-m", package], check=True, capture_output=True)
            key = base64.b64encode(public.read_bytes()).decode()
            signature = base64.b64encode(signature_path.read_bytes()).decode()
            release.verify_update(package, signature, key, "0.1.0")
            package.write_bytes(b"changed")
            with self.assertRaises(subprocess.CalledProcessError):
                release.verify_update(package, signature, key, "0.1.0")


if __name__ == "__main__":
    unittest.main()
