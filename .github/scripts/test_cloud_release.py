"""Exercise the release lock's cloud side without using real credentials."""
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import cloud_release as cloud


class CloudRelease(unittest.TestCase):
    def setUp(self):
        self.root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.state = self.root / "stage.json"
        self.version = "1.0.0-rc.10"
        self.release = None
        self.writes = []
        self.files = cloud.payload(self.version)
        self.feed = {"version": self.version, "notes": "织声", "platforms": {}}
        for name, (_, update) in self.files.items():
            path = self.root / name
            path.write_text(name)
            if update:
                signature = "signature-" + update
                (self.root / (name + ".sig")).write_text(signature)
                self.feed["platforms"][update] = {
                    "signature": signature, "url": cloud.cloud_url(self.version, name)}
        cloud.write_json(self.root / "updater.json", self.feed)
        cloud.write_json(self.root / "taletwill.json", self.feed)
        checksums = self.root / "SHA256SUMS"
        checksums.write_text("verified build")
        self.enterContext(patch.dict(os.environ, CHECKSUMS_SHA256=cloud.digest(checksums)))
        self.enterContext(patch.object(cloud, "cli", self.fake_cli))

    def fake_cli(self, channel, action, *args):
        self.assertEqual(channel, "candidate")
        if action == "list":
            return [self.release] if self.release else []
        if action == "show":
            self.assertEqual(args[0], self.release["id"])
            return self.release
        self.writes.append(action)
        if action == "draft":
            self.assertIsNone(self.release)
            self.release = dict(id="0"*26, appId=cloud.APP_ID, notes=args[-1], channel=channel,
                                status="Draft", version=self.version, assets=[])
            return self.release
        self.assertEqual(self.release["status"], "Draft")
        self.assertEqual(args[0], self.release["id"])
        if action == "publish":
            self.release["status"] = "Published"
            return
        self.assertEqual(action, "upload")
        options = dict(zip(args[1::2], args[2::2], strict=True))
        path = options["--file"]
        sig = options.get("--signature")
        self.release["assets"].append(dict(
            id=f"{len(self.release['assets']) + 1:026}", filename=path.name,
            publicPlatform=options.get("--public-platform"), updatePlatform=options.get("--update-platform"),
            size=str(path.stat().st_size), signature=sig.read_text() if sig else None))

    def stage(self, publish=False):
        cloud.reconcile(self.root, self.version, self.state, publish=publish)

    def test_upload_and_recover_without_publishing_twice(self):
        self.stage()
        self.assertEqual(self.writes, ["draft"] + ["upload"] * 5)
        assets = self.release["assets"]
        self.assertEqual({a["publicPlatform"] for a in assets},
                         {"nsis-x86_64", "dmg-aarch64", "appimage-x86_64", None})
        self.assertEqual({a["updatePlatform"] for a in assets}, {*cloud.TARGETS, None})
        self.assertEqual([a["filename"] for a in assets if a["updatePlatform"] == "darwin-aarch64"],
                         ["TaleTwill_1.0.0-rc.10_aarch64.app.tar.gz"])
        assets.pop()
        self.writes.clear()
        self.stage()
        self.stage(True)
        self.stage()
        self.stage(True)
        self.assertEqual(self.writes, ["upload", "publish"])
        assets.pop()
        with self.assertRaisesRegex(SystemExit, "Incomplete"):
            self.stage()

    def test_reject_drift_before_promoting(self):
        self.stage()
        self.writes.clear()
        asset = next(a for a in self.release["assets"] if a["signature"])
        for item, key, value in [(self.release, "notes", "other digest"),
                                 (self.release, "channel", "speedtest"),
                                 (self.release, "appId", "other"),
                                 (asset, "size", "0"), (asset, "signature", "other"),
                                 (asset, "id", "2"*26), (asset, "filename", "unknown")]:
            with self.subTest(key=key), patch.dict(item, {key: value}), self.assertRaises(SystemExit):
                self.stage(True)
        self.assertEqual(self.writes, [])

    def test_mixed_channel_fails_before_any_cloud_writes(self):
        self.feed["platforms"]["darwin-aarch64"]["url"] = "https://example.org/unsigned"
        cloud.write_json(self.root / "updater.json", self.feed)
        with self.assertRaisesRegex(SystemExit, "Inconsistent"):
            self.stage()
        self.assertEqual(self.writes, [])

    def test_reject_rollback_and_duplicate_versions(self):
        self.assertGreater(cloud.ordering(self.version), cloud.ordering("1.0.0-rc.9"))
        self.stage()
        newer = {**self.release, "version": "1.0.0-rc.11", "status": "Published"}
        for extra in (newer, self.release):
            with patch.object(cloud, "cli", return_value=[extra, self.release]), self.assertRaises(SystemExit):
                self.stage()

    def test_verifies_cdn_file_identity_and_native_signatures(self):
        self.stage()
        staged = cloud.read_json(self.state)
        def fetch(url, path):
            self.assertTrue(url.endswith("?channel=candidate"))
            parts = url.split("?")[0].split("/")
            if parts[-1] == "0.0.0":
                target = parts[-2]
                name = cloud.files_by_target(self.version, target)[1]
                cloud.write_json(path, dict(version=self.version, signature="signature-" + target,
                                             url=f"{cloud.CDN}/asset/{staged['assets'][name]}?from=cli"))
            else:
                name = parts[-1]
                path.write_bytes((self.root / name).read_bytes())
            return f"{cloud.CDN}/asset/{staged['assets'][name]}"

        with patch.object(cloud, "download", fetch):
            cloud.verify(self.root, self.version, staged)
            self.feed["platforms"]["linux-x86_64"]["signature"] = "bad"
            cloud.write_json(self.root / "updater.json", self.feed)
            with self.assertRaisesRegex(ValueError, "native"):
                cloud.verify(self.root, self.version, staged)
        with patch.object(cloud, "download", return_value="https://example.org"), self.assertRaises(ValueError):
            cloud.verify(self.root, self.version, staged)
