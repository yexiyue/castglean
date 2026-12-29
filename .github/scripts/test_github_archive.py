import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import github_archive as github

from github_archive import check_order, missing_assets


class Archive(unittest.TestCase):
    stable = dict(tagName="v0.3.9", isDraft=False, isPrerelease=False, isLatest=True)
    asset = dict(name="installer", size=10, digest="sha256:abc", state="uploaded")
    expected = {"installer": (10, "sha256:abc"), "manifest": (5, "sha256:def")}

    def test_stable_order_and_reruns(self):
        self.assertIsNone(check_order([self.stable], "v0.3.10", False))
        self.assertIsNone(check_order([self.stable], "v0.3.8-rc.1", True))
        self.assertFalse(check_order([self.stable], "v0.3.9", False))
        for tag, rc in [("v0.3.8", False), ("v0.3.9", True)]:
            with self.assertRaises(SystemExit):
                check_order([self.stable], tag, rc)

    def test_only_resume_matching_drafts(self):
        draft = dict(isDraft=True, isPrerelease=False, assets=[self.asset])
        self.assertEqual(missing_assets(draft, self.expected, True, False), ["manifest"])
        with self.assertRaises(SystemExit):
            missing_assets(draft | dict(isDraft=False), self.expected, False, False)
        for change in [dict(size=9), dict(digest="other"), dict(state="open"), dict(name="extra")]:
            with self.assertRaises(SystemExit):
                missing_assets(draft | dict(assets=[self.asset | change]), self.expected, True, False)
        with self.assertRaises(SystemExit):
            missing_assets(draft | dict(assets=[self.asset, self.asset]), self.expected, True, False)

    def test_upload_missing_once_then_recheck_without_writes(self):
        root = Path(self.enterContext(tempfile.TemporaryDirectory()))
        out, env = root / "outputs", root / "env"
        directory = root / "checked"
        directory.mkdir()
        sums = directory / "SHA256SUMS"
        sums.write_bytes(b"sample")
        digest = github.digest(sums)
        draft = dict(isDraft=True, isPrerelease=False, assets=[])
        complete = draft | dict(assets=[dict(name=sums.name, size=6,
                                             digest="sha256:" + digest, state="uploaded")])
        self.enterContext(patch.dict(os.environ, GITHUB_ENV=str(env), GITHUB_OUTPUT=str(out)))
        self.enterContext(patch.object(github, "TAG", "v0.3.9"))
        self.enterContext(patch.object(github, "release_version", return_value="0.3.9"))
        with patch.object(github, "gh", side_effect=["[]", "", json.dumps(draft), "",
                                                     json.dumps(complete)]) as gh:
            github.archive(directory)
            self.assertEqual([c.args[0] for c in gh.call_args_list],
                             ["list", "create", "view", "upload", "view"])
            self.assertEqual(gh.call_args_list[3].args, ("upload", "v0.3.9", str(sums)))
        self.assertEqual(out.read_text(), "draft=true\nlatest=true\n")
        self.assertEqual(env.read_text(), f"CHECKSUMS_SHA256={digest}\n")
        with patch.object(github, "gh", side_effect=[json.dumps([self.stable]),
                                                     json.dumps(complete | self.stable)]) as gh:
            github.archive(directory)
            self.assertEqual([c.args[0] for c in gh.call_args_list], ["list", "view"])
        self.assertTrue(out.read_text().endswith("draft=false\nlatest=false\n"))
