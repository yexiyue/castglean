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

import desktop_release as release


class StopBeforeBuild(Exception):
    pass


class DevelopmentConfig(unittest.TestCase):
    def test_debug_bridge_is_opt_in(self):
        cargo = tomllib.loads((release.TAURI / "Cargo.toml").read_text(encoding="utf-8"))
        self.assertTrue(cargo["dependencies"]["tauri-plugin-mcp-bridge"]["optional"])
        self.assertEqual(cargo["features"]["mcp-development"], ["dep:tauri-plugin-mcp-bridge"])
        for feature in ("default", "cuda-worker"):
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
    def test_platform_exception_is_exact(self):
        for tag, required in [
            ("v0.1.0", False), ("v0.1.0-rc.16", False), ("v0.1.1", True),
            ("v0.2.0", False), ("v0.2.1", False), ("v0.2.2", True), ("v0.3.0", True),
            ("v0.10.0", True), ("v1.0.0", True), ("v1.0.0-rc.1", False),
        ]:
            with self.subTest(tag=tag):
                self.assertIs(release.requires_platform_certificate(tag), required)
        for tag in ("v0.1.0b", "0.1.0", "v0.1.0-rc.0", "v0.1.0\n", ""):
            with self.assertRaises(SystemExit):
                release.requires_platform_certificate(tag)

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
            ("v0.1.0-rc.1", self.candidate, self.stable),
            ("v0.1.1", self.stable, self.candidate),
        ]:
            release.check_update_key(tag, allowed)
            for invalid in (denied, ""):
                with self.assertRaises(SystemExit):
                    release.check_update_key(tag, invalid)

    def config(self, tag, target, omit=None):
        env = dict(TAURI_SIGNING_PRIVATE_KEY="fake", TAURI_SIGNING_PRIVATE_KEY_PASSWORD="fake",
                   CASTGLEAN_UPDATE_PUBLIC_KEY=self.candidate if "-rc." in tag else self.stable,
                   RC_FEED_TAG="v0.1.0-rc.16", APPLE_CERTIFICATE="")
        if omit:
            env.pop(omit)
        with TemporaryDirectory() as temp, patch.dict(os.environ, env, clear=True), \
                patch.object(release, "TAURI", Path(temp)), patch.object(release, "TAG", tag), \
                patch.object(release, "release_version", return_value=tag[1:]), \
                patch.object(release, "build_cuda_worker", return_value=Path("worker.exe")) as worker, \
                patch.object(release, "command", side_effect=StopBeforeBuild) as command:
            with self.assertRaises(StopBeforeBuild):
                release.build(target, Path(temp)/"dist")
            config = Path(temp)/"target/desktop-release-config"/(target+".json")
            if target.startswith("windows"):
                self.assertFalse(worker.call_args.args[2])
            return json.loads(config.read_bytes()), command.call_args.kwargs["env"]

    def test_stable_exceptions_keep_identity_feed_and_signed_version(self):
        for tag in ("v0.1.0", "v0.2.0", "v0.2.1"):
            for target in release.TARGETS:
                with self.subTest(tag=tag, target=target):
                    self.check_stable_config(tag, target)

    def check_stable_config(self, tag, target):
        config, env = self.config(tag, target)
        self.assertNotIn("identifier", config)
        self.assertNotIn("productName", config)
        self.assertNotIn("APPLE_CERTIFICATE", env)
        self.assertEqual(env["CASTGLEAN_UPDATE_CHANNEL"], "stable")
        self.assertTrue(config["bundle"]["createUpdaterArtifacts"])
        if target.startswith("darwin"):
            self.assertEqual(config["bundle"]["macOS"]["signingIdentity"], "-")
        else:
            self.assertNotIn("certificateThumbprint", config["bundle"]["windows"])
        updater = config["plugins"]["updater"]
        self.assertEqual(updater["pubkey"], self.stable)
        self.assertTrue(updater["requireSignedVersion"])
        self.assertTrue(updater["endpoints"][0].endswith("/releases/latest/download/taletwill.json"))

    def test_candidate_has_separate_identity_and_feed(self):
        candidate, env = self.config("v0.1.0-rc.16", "darwin-aarch64")
        self.assertEqual(candidate["identifier"], "com.yexiyue.castglean.rc")
        self.assertEqual(env["CASTGLEAN_UPDATE_CHANNEL"], "candidate")
        self.assertIn("/download/v0.1.0-rc.16/", candidate["plugins"]["updater"]["endpoints"][0])

    def test_missing_secrets_and_wrong_signed_version_fail_closed(self):
        for missing in ("TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"):
            with self.assertRaises(SystemExit):
                self.config("v0.1.0", "darwin-aarch64", omit=missing)
        with self.assertRaisesRegex(SystemExit, "macOS signing"):
            self.config("v0.1.1", "darwin-aarch64")
        with self.assertRaises((KeyError, SystemExit)):
            self.config("v0.1.1", "windows-x86_64")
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

    def test_draft_has_exact_assets_and_both_update_signatures(self):
        release.assemble(self.inbox, self.out)
        self.assertEqual(self.verify.call_count, 2)
        feed = release.read_json(self.out / "taletwill.json")
        self.assertEqual(feed["notes"], "Summary")
        self.assertEqual(set(feed["platforms"]), set(release.TARGETS))
        sums = (self.out / "SHA256SUMS").read_text().splitlines()
        self.assertEqual(len(sums), 12)
        legacy = release.read_json(self.out / "latest.json")
        for target, entry in legacy["platforms"].items():
            current = release.files_by_target("0.1.0", target)[1]
            alias = current.replace("TaleTwill_", "CastGlean_")
            self.assertEqual(entry["url"], f"https://github.com/yexiyue/castglean/releases/download/v0.1.0/{alias}")
            self.assertEqual(entry["signature"], feed["platforms"][target]["signature"])
            self.assertEqual((self.out / alias).read_bytes(), (self.out / current).read_bytes())
        self.assertEqual(sums, [f"{release.digest(p)}  {p.name}" for p in sorted(self.out.iterdir())
                                if p.name != "SHA256SUMS"])

    def test_display_uses_localized_notes_and_exact_archive_sizes(self):
        notes = release.ROOT / ".github/release-notes/v0.1.0.md"
        info = {"highlights": {"zh": ["连播"], "en": ["Queue"]},
                "notices": {target: {"zh": "备份", "en": "Back up"} for target in release.TARGETS}}
        import json
        notes.write_text("Summary\n\n<!-- castglean-update " + json.dumps(info) + " -->")
        release.assemble(self.inbox, self.out)
        feed = release.read_json(self.out / "taletwill.json")
        self.assertEqual(feed["notes"], "Summary")
        self.assertEqual(feed["castglean"]["highlights"], info["highlights"])
        for target in release.TARGETS:
            name = release.files_by_target("0.1.0", target)[1]
            self.assertEqual(feed["castglean"]["size_bytes"][target], len(name))
            self.assertEqual(feed["platforms"][target]["signature"], name + ".sig")
        del info["notices"]["darwin-aarch64"]["en"]
        with self.assertRaises(SystemExit):
            release.update_display("<!-- castglean-update " + json.dumps(info) + " -->", {})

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
