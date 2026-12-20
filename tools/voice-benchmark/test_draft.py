from copy import deepcopy
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import draft
import paired
import readback
from pilot import ROLES
from release_review import review
from test_paired import fixture


class PrivateTrial(unittest.TestCase):
    def test_second_measurement_must_use_the_same_reference_script_and_seed(self):
        result = fixture()
        result.update(engine="qwen", model="1.7b-base", revision="base", device="metal",
                      scripts=paired.SCRIPTS, seed=3279)
        for item in result["items"]:
            item.update(revision="design", rawSha256=item["reference"]["sha256"])
            item["reference"]["rate"] = 24000
        alt = deepcopy(result)
        alt.update(engine="voxcpm", model="2b-q8_0", revision="alternate")
        original = result["items"][0]
        args = ("narrator-01", original, result["items"], result)
        form = draft.sheet(*args, alt)
        self.assertEqual([(r["engine"], r["status"]) for r in form["matrix"]],
                         [("qwen", "untested"), ("voxcpm", "untested")])
        self.assertEqual(form["trial"]["alternateProbes"], alt["items"][0]["probes"])
        for change in [lambda r: r.update(seed=11), lambda r: r.update(scripts={}),
                       lambda r: r["items"][0].update(text="另一个稿子"),
                       lambda r: r["items"][0]["reference"].update(sha256="other")]:
            bad = deepcopy(alt)
            change(bad)
            with self.assertRaisesRegex(ValueError, "相同参考"):
                draft.sheet(*args, bad)

    def test_internal_controls_cannot_claim_approval(self):
        result = fixture()
        result.update(engine="qwen", model="1.7b-base", revision="base", device="metal", seed=3279)
        for item in result["items"]:
            item.update(revision="design", rawSha256=item["reference"]["sha256"])
            item["reference"]["rate"] = 24000
        assets = set()
        for slot, role in ROLES.items():
            for engine in draft.ENGINES:
                key = f'{engine}-{role["code"]}-c'
                selected, = [i for i in result["items"] if i["key"] == key]
                form = draft.sheet(slot, selected, result["items"], result)
                control = draft.control(form, "c")
                self.assertTrue(control["asset"].startswith("trial-"))
                self.assertIn("试样", control["name"])
                assets.add(control["asset"])
                self.assertFalse(form["selected"] or form["asset"] or form["reviewer"])
                self.assertFalse(any(form["proof"].values()) or any(form["checks"].values()))
                self.assertEqual(len(form["candidates"]), 6)
                self.assertTrue(all(not c["decision"] for c in form["candidates"]))
                self.assertEqual(form["trial"]["candidate"], key)
                self.assertEqual(form["previewSha256"], selected["probes"]["short"]["sha256"])
                self.assertEqual(form["matrix"][0]["status"], "untested")
                with self.assertRaisesRegex(ValueError, "缺失"):
                    review(form, b"ref", b"preview")
        self.assertEqual(len(assets), 8)

    def test_clone_revision_is_bound_to_model_calibration_and_text(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(paired, "revision", return_value="abc"):
            root = Path(tmp)
            for clone, suffix in [("qwen", ""), ("voxcpm", "-candle-v1")]:
                directory = root/paired.CLONES[clone][2]
                directory.mkdir()
                log = directory/"inference.log"
                correct = f"revision backend-owned-text-v2:abc{suffix}:official-backend-text-v3"
                for line in (correct.replace("-v3", "-v4"), correct.replace("abc", "other"),
                             correct+"\n"+correct, correct.replace("abc", "abc-candle-v1" if not suffix else "abc-x")):
                    log.write_text(line)
                    with self.assertRaisesRegex(ValueError, "克隆修订"):
                        paired.analyze(directory, clone)
                log.write_text(correct)
                paired.write(directory/"references.json", [])
                (directory/"input.txt").write_text("")
                (directory/"references.tsv").write_text("")
                with patch.object(paired, "reference_rows", return_value=[]):
                    result = paired.analyze(directory, clone)
                self.assertEqual(result["revision"], correct.split()[1])
                self.assertEqual(result["engine"], clone)

    def test_alternate_cloner_does_not_duplicate_reference_readback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root/paired.CLONES["voxcpm"][2]
            directory.mkdir()
            item = fixture()["items"][0]
            for kind, info in item["probes"].items():
                (directory/(item["key"]+"-"+kind+".wav")).write_bytes((item["key"]+kind).encode())
            result = dict(engine="voxcpm", items=[item])
            self.assertEqual(len(list(readback.clips(root, result, None))), 4)
            with self.assertRaises(ValueError):
                list(readback.clips(root, result, root))
            (directory/(item["key"]+"-short.wav")).write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "摘要"):
                list(readback.clips(root, result, None))


if __name__ == "__main__":
    unittest.main()
