import copy
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import baseline
import blind
import paired
from pilot import ENGINES, requests


def floats(sample):
    payload = struct.pack("<f", sample)*8000
    return (b"RIFF" + struct.pack("<I", len(payload)+60) + b"WAVEfmt " +
            struct.pack("<IHHIIHHHHI", 40, 65534, 1, 8000, 32000, 4, 32, 22, 32, 1) +
            bytes.fromhex("0300000000001000800000aa00389b71") +
            b"data" + struct.pack("<I", len(payload)) + payload)


def fixture():
    records = []
    for engine in ENGINES:
        for line in requests():
            take, seed, text, design = line.split("|")
            key = engine + "-" + take

            def clip(kind):
                return dict(sha256=paired.digest((key+kind).encode()), ms=1000, rmsDb=-25.0)

            records.append(dict(key=key, take=take, seed=int(seed), description=design,
                                text=text, engine=engine, reference=clip("reference"),
                                probes={k: clip(k) for k in paired.SCRIPTS}))
    return {"items": records}


class AudioTest(unittest.TestCase):
    def test_float_and_pcm_are_checked_without_resampling(self):
        data = paired.canonical(floats(0.25))
        self.assertEqual(paired.canonical(data), data)
        info = paired.measure(data, 15)
        self.assertEqual((info["rate"], info["ms"], info["peak"]), (8000, 1000, 8192))
        for value in [0, 1, -1, float("nan"), float("inf"), -1.1]:
            with self.subTest(value=value), self.assertRaises(ValueError):
                paired.canonical(floats(value))
        for broken in (data + b"tag", floats(0.2)[:-1], floats(0.2).replace(b"WAVE", b"JUNK")):
            with self.assertRaises(ValueError):
                paired.canonical(broken)

    def test_inference_log_consistency(self):
        row = "N1-a 2 4 0.5 4137"
        self.assertEqual(paired.inference_rows(["load 3", row], ["N1-a"])["N1-a"], (2, 4000, "4137"))
        for lines in ([], [row, row], ["N1-a inf 4 0.5 4137"], ["N1-a 2 4 7 4137"]):
            with self.assertRaises(ValueError):
                paired.inference_rows(lines, ["N1-a"])

    def test_duplicate_references_and_persisted_changes_fail_closed(self):
        pcm = paired.canonical(floats(0.4))
        items = [(dict(key=name, text="正文", reference=paired.measure(pcm, 15)), pcm)
                 for name in ("A", "B")]
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with patch.object(paired, "reference_rows", return_value=items), self.assertRaises(ValueError):
                paired.freeze(root, root/"comparisons")
            paired.write(root/"comparisons"/"results.json", dict(seconds=2, version=1))
            with patch.object(paired, "analyze", return_value=dict(version=2)), self.assertRaises(ValueError):
                paired.verified(root)


class BlindTest(unittest.TestCase):
    def setUp(self):
        self.layout = blind.new_layout()
        self.sheet, self.key = blind.manifest(fixture(), self.layout)
        vote = dict(scores=[5, 4, 3], checked=True, flags=[], note="")
        self.first = dict(version=1, batch=self.sheet["batch"], reviewer="first",
                          reviews=[dict(take=g["take"], x=g["x"], clips=copy.deepcopy(g["clips"]),
                                        identity=self.layout[g["take"]]["test"], preference="tie",
                                        A=copy.deepcopy(vote), B=copy.deepcopy(vote))
                                   for g in self.sheet["groups"]])
        self.second = copy.deepcopy(self.first)
        self.second["reviewer"] = "second"

    def test_balanced_hidden_pairs(self):
        self.assertEqual(len(self.key), 12)
        public = json.dumps(self.sheet)
        for engine in ENGINES:
            self.assertNotIn(engine, public)
            self.assertEqual(sum(row["first"] == engine for row in self.layout.values()), 6)
        self.assertEqual(len({v for group in self.key.values() for v in group.values()}), 24)
        for field, value in (("seed", 0), ("text", "不同文本"), ("rejected", "不合格")):
            changed = fixture()
            changed["items"][0][field] = value
            with self.assertRaises(ValueError):
                blind.manifest(changed, self.layout)

    def test_presets_conceal_models_and_keep_all_twenty_originals(self):
        models = {name: dict(clips={kind: dict(sha256=paired.digest((name+kind).encode()),
                                               ms=1000, rmsDb=-16, seconds=99)
                                    for kind in baseline.TEXTS}) for name in baseline.MODELS}
        data = dict(scripts=baseline.TEXTS, models=models)
        layout = blind.preset_layout()
        sheet, key = blind.preset_manifest(data, layout)
        self.assertEqual(set(baseline.MODELS), {m for pair in key.values() for m in pair.values()})
        hidden = json.dumps(sheet)
        for name in [*baseline.MODELS, "seconds"]:
            self.assertNotIn(name, hidden)
        self.assertEqual(len({clip["sha256"] for g in sheet["groups"]
                              for side in g["clips"].values() for clip in side.values()}), 20)
        for group, side in zip(sheet["groups"], layout["tests"], strict=True):
            self.assertEqual(group["x"], group["clips"][side]["numbers"]["sha256"])
        for bad in (dict(order=["qwen"]*4), dict(tests=["A", "A"])):
            with self.assertRaisesRegex(ValueError, "分组"):
                blind.preset_manifest(data, {**layout, **bad})

    def test_alternate_engine_has_a_separate_mapping_and_rejects_wrong_batch(self):
        changed = fixture()
        changed["items"][0]["probes"]["short"]["sha256"] = paired.digest(b"other")
        with tempfile.TemporaryDirectory() as tmp, patch.object(blind, "verified", return_value=changed):
            root = Path(tmp)
            paired.write(root/"blind.json", self.layout)
            with self.assertRaisesRegex(ValueError, "解盲"):
                blind.listening_sheet(root, False, clone="voxcpm")
            with self.assertRaisesRegex(ValueError, "分别评审"):
                blind.listening_sheet(root, True, clone="voxcpm")
            page = blind.listening_sheet(root, False, clone="voxcpm", create=True)
            self.assertEqual(page, blind.listening_sheet(root, False, clone="voxcpm"))
            self.assertEqual(self.layout, blind.read(root/"blind.json"))
            with self.assertRaisesRegex(ValueError, "批次"):
                blind.validate_export(page[0], self.first)

    def test_only_matching_complete_independent_reviews_count(self):
        for mutate in (
            lambda r: r.update(reviewer=" FIRST "),
            lambda r: r.update(batch="different"),
            lambda r: r["reviews"].pop(),
            lambda r: r["reviews"].reverse(),
            lambda r: r["reviews"][0]["A"].update(scores=[True, 4, 5]),
            lambda r: r["reviews"][0]["A"].update(flags=["errors"]),
            lambda r: r["reviews"][0]["A"].update(checked=False),
            lambda r: r["reviews"][0].update(identity=""),
            lambda r: r["reviews"][0]["clips"]["A"]["short"].update(sha256="other"),
        ):
            changed = copy.deepcopy(self.second)
            mutate(changed)
            with self.assertRaises(ValueError):
                blind.compare(self.sheet, self.key, self.first, changed)

    def test_one_failure_does_not_disappear_in_means(self):
        row = self.second["reviews"][0]
        row["A"].update(flags=["leak"], note="短对白 0:01", scores=[3, 4, 5])
        row["identity"] = "unsure"
        result = blind.compare(self.sheet, self.key, self.first, self.second)["candidates"]
        self.assertEqual(len(result), 24)
        self.assertEqual(result[0]["means"], [4, 4, 4])
        self.assertIn("串读参考", result[0]["issues"])
        self.assertIn("同组辨识未通过", result[1]["issues"])
        self.assertEqual(result[2]["issues"], ["角色适配"])


if __name__ == "__main__":
    unittest.main()
