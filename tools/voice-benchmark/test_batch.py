import copy
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import audition
import batch
from inventory import Clip, screening
from paired import CLONES, SCRIPTS, digest
from pilot import ENGINES, GROUPS, requests
from production import PLAN
import paired
import recover_probes
import retake
from test_paired import floats
from test_readback import sample


def fixture(path):
    """A short synthetic tone under a test directory. Never an input to collect()."""
    data = sample(1020)
    path.write_bytes(data)
    catalog = {}
    tracks = ["reference"] + [f"{c}-{k}" for c in CLONES for k in SCRIPTS]
    for slot in PLAN:
        voices = {}
        for engine in ENGINES:
            for letter in ("abcd" if slot == "young-m-01" else "abc"):
                key = f"{engine}-{batch.ROSTER[slot]['code']}-{letter}"
                voices[key] = {name: Clip(path, dict(sha256=digest(data), ms=1020,
                                    rmsDb=-25 if letter == "a" else -23),
                                    dict(edits=[], id=key)) for name in tracks}
        catalog[slot] = voices
    return catalog


class ProductionTest(unittest.TestCase):
    def test_slot_plan_and_design_inputs(self):
        batch.check_roster()
        self.assertEqual(len(PLAN), 32)
        lengths = [len(list(requests(group=group))) for group in GROUPS]
        self.assertEqual(lengths, [6, 15, 15, 15, 15, 18])
        rows = list(requests()) + [line for group in GROUPS for line in requests(group=group)]
        self.assertEqual(len(rows), 96)
        self.assertEqual(len({line.split("|")[0] for line in rows}), 96)
        self.assertEqual(len(list(requests("D1"))), 1)
        with self.assertRaisesRegex(ValueError, "未知"):
            list(requests(group="not-a-group"))
        with patch.dict(batch.ROSTER["young-m-02"], gender="女"), self.assertRaises(ValueError):
            batch.check_roster()

    def test_only_failed_seed_can_change(self):
        first, *remaining = list(requests(group="narrator"))
        new = remaining[0]
        old = new.replace(new.split("|")[1], "1", 1)
        before, after = [first, old, *remaining[1:]], [first, *remaining]
        log = ["N3-a 1 2 0.5 44137", "Error: frame limit reached"]
        self.assertEqual(retake.failure(before, after, log), (1, "N3-b", "1"))
        for invalid in (before, [first+"!", *remaining], [first, new+"!", *remaining[1:]],
                        after[:-1], [*after[:-1], "changed"]):
            with self.assertRaises(ValueError):
                retake.failure(before, invalid, log)
        with self.assertRaises(ValueError):
            retake.failure(before, after, [log[0], "Error: IO"])

    def test_retake_preserves_prefix_and_archives_attempt(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            engine = "qwen-voicedesign"
            folder = root/"narrator"/engine
            folder.mkdir(parents=True)
            rows = list(requests(group="narrator"))
            old = [rows[0], rows[1].replace("|46721|", "|1|"), *rows[2:]]
            (folder/"input.txt").write_text("\n".join(old)+"\n")
            (folder/"inference.log").write_text("N3-a 1 1 1 44137\nError: frame limit reached\n")
            (folder/"N3-a.wav").write_bytes(floats(.1))

            def synthesize(_, work, args, text):
                self.assertEqual(args, ["design", engine, "metal"])
                self.assertEqual(text.splitlines(), rows[1:])
                lines = []
                for i, row in enumerate(rows[1:]):
                    name, seed, *_ = row.split("|")
                    (work/(name+".wav")).write_bytes(floats(.2+.1*i))
                    lines.append(f"{name} 1 1 1 {seed}")
                (work/"inference.log").write_text("\n".join(lines)+"\n")

            with patch.object(retake, "invoke", side_effect=synthesize), \
                    patch.object(retake, "revision", return_value="test"):
                retake.resume(root, root, "narrator", engine)
            self.assertEqual((folder/"N3-a.wav").read_bytes(), floats(.1))
            self.assertEqual((folder/"input.txt").read_text().splitlines(), rows)
            self.assertEqual(len(list(folder.glob("*.wav"))), len(rows))
            self.assertTrue((folder.parent/"attempts"/(engine+"-N3-b-1")/"retained.json").is_file())
            with self.assertRaises(ValueError):
                retake.resume(root, root, "narrator", engine)


class CloneRecoveryTest(unittest.TestCase):
    def test_one_frozen_seed_only_for_truncated_script(self):
        before = ["a|ref|甲||1", "b|ref|乙||1", "c|ref|丙||1"]
        after = [before[0], "b|ref|乙||2", before[2]]
        log = ["revision test", "load 1", "a 1 1 1 0.5", "Error: frame limit reached"]
        self.assertEqual(recover_probes.failed_probe(before, after, log), (1, "b", "1"))
        for changed in (before, [before[0], "b|ref|其他句子||2", before[2]],
                        [*after[:-1], "c|ref|丙||3"], after[:-1]):
            with self.assertRaises(ValueError):
                recover_probes.failed_probe(before, changed, log)
        with self.assertRaises(ValueError):
            recover_probes.failed_probe(before, after, [*log[:-1], "Error: IO"])

    def test_recover_and_reverify_with_original_prefix_and_new_seed(self):
        key = "qwen-voicedesign-M1-a"
        data = sample(1000)
        header = "revision backend-owned-text-v2:pin:official-backend-text-v3\nload 1\n"

        def refs(*_):
            return [(dict(key=key, text="参考", reference=paired.measure(data, 15)), data)]

        with tempfile.TemporaryDirectory() as d, patch.object(paired, "reference_rows", refs), \
                patch.object(paired, "revision", return_value="pin"):
            root = Path(d)
            old = root/"comparisons"
            planned = paired.freeze(root, old)
            inputs = planned.splitlines()
            self.assertEqual(inputs[-1].split("|")[-1], "3280")
            (old/"input.txt").write_text(planned.replace("||3280", "||3279"))
            log = header
            for i, line in enumerate(inputs[:-1]):
                name = line.split("|")[0]
                (old/(name+".wav")).write_bytes(sample(1000, value=456+i))
                log += f"{name} 1 1 1 0.1\n"
            (old/"inference.log").write_text(log+"Error: frame limit reached\n")

            def synthesize(_, folder, args, payload):
                self.assertEqual(payload, inputs[-1]+"\n")
                self.assertEqual(args, ["qwen", "1.7b-base", "metal"])
                (folder/(key+"-emotion.wav")).write_bytes(sample(1000, value=999))
                (folder/"inference.log").write_text(header+key+"-emotion 2 1 2 0.1\n")

            with patch.object(recover_probes, "invoke", side_effect=synthesize):
                recover_probes.resume(root, root, "qwen")
            result = paired.verified(root)
            self.assertEqual(result["seedOverrides"], {key+"-emotion": 3280})
            self.assertEqual(result["seconds"], 5)
            self.assertEqual((old/(key+"-short.wav")).read_bytes(), sample(1000, value=456))
            archive = root/"attempts"/("qwen-"+key+"-emotion-3279")
            self.assertIn("||3279", (archive/"original"/"input.txt").read_text())
            self.assertEqual(len(json.loads((archive/"retained.json").read_text())), 3)
            with self.assertRaisesRegex(ValueError, "已完成"):
                recover_probes.resume(root, root, "qwen")
            with patch.dict(paired.PROBE_SEEDS, {key+"-emotion": 3281}), self.assertRaises(ValueError):
                paired.verified(root)

    def test_retake_only_rejected_probe_and_keep_other_renderer(self):
        key = "voxcpm-Y5-c"
        voice = sample(1000)
        header = "revision backend-owned-text-v2:pin-candle-v1:official-backend-text-v3\nload 1\n"

        def refs(*_):
            return [(dict(key=key, text="参考", reference=paired.measure(voice, 15)), voice)]

        with tempfile.TemporaryDirectory() as d, patch.object(paired, "reference_rows", refs), \
                patch.object(paired, "revision", return_value="pin"):
            root = Path(d)
            old = root / "comparisons-voxcpm"
            script = paired.freeze(root, old, "voxcpm")
            original = script.replace("||3280", "||3279")
            self.assertEqual(paired.freeze(root, root / "comparisons", "qwen"), original)
            (old / "input.txt").write_text(original)
            log = header
            for i, line in enumerate(original.splitlines()):
                name = line.split("|")[0]
                ms = 500 if i == 0 else 1000
                (old / (name+".wav")).write_bytes(sample(ms, value=432+i))
                log += f"{name} 1 {ms/1000} {1000/ms} 0.1\n"
            (old / "inference.log").write_text(log)
            result = paired.analyze(old, "voxcpm", prior_seeds={})
            paired.write(old / "results.json", dict(**result, seconds=4))
            with patch.dict(paired.CLONE_PROBE_SEEDS["voxcpm"], {key+"-long": 3281}):
                with self.assertRaisesRegex(ValueError, "已验收"):
                    recover_probes.replace_rejected(root, root, "voxcpm")
            def synthesize(_, folder, args, payload):
                self.assertEqual(payload, script.splitlines()[0]+"\n")
                self.assertEqual(args, ["voxcpm", "2b-q8_0", "metal"])
                (folder / (key+"-short.wav")).write_bytes(sample(1000, value=999))
                (folder / "inference.log").write_text(header+key+"-short 2 1 2 0.1\n")

            with patch.object(recover_probes, "invoke", side_effect=synthesize):
                recover_probes.replace_rejected(root, root, "voxcpm")
            verified = paired.verified(root, "voxcpm")
            self.assertEqual(verified["seedOverrides"], {key+"-short": 3280})
            self.assertEqual(verified["seconds"], 5)
            self.assertEqual((old / (key+"-long.wav")).read_bytes(), sample(1000, value=434))
            archive, = (root / "attempts").iterdir()
            self.assertEqual((archive / "original" / "input.txt").read_text(), original)
            self.assertEqual(len(json.loads((archive / "retained.json").read_text())), 3)
            with self.assertRaisesRegex(ValueError, "没有被"):
                recover_probes.replace_rejected(root, root, "voxcpm")
            (old / (key+"-long.wav")).write_bytes(voice)
            with self.assertRaisesRegex(ValueError, "原始批次"):
                recover_probes.replace_rejected(root, root, "voxcpm")


class AuditionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.catalog = fixture(self.root/"test.wav")
        self.layout = audition.new_layout(self.catalog)
        self.sheet, self.media = audition.manifest(self.catalog, self.layout)
        self.report = dict(version=1, kind=audition.KIND, batch=self.sheet["batch"], reviewer="小雨",
                           cursor=0, answers=[dict(choice="A", note="") for _ in PLAN])

    def test_review_page_uses_only_verified_local_source_paths(self):
        for takes in self.catalog.values():
            for recordings in takes.values():
                for clip in recordings.values():
                    clip.row.update(
                        expected="原稿",
                        transcribed="</script><i>回读</i>",
                        sha256=clip.info["sha256"],
                    )
        private = audition.render_review(self.catalog, self.sheet["batch"], self.root)
        self.assertNotIn("</script><i>", private)
        self.assertNotIn(str(self.root), private)
        self.assertEqual(private.count('"src":"test.wav"'), len(self.media))
        self.assertNotIn("回读", audition.page(self.sheet).decode())
        clip.row["sha256"] = "wrong"
        with self.assertRaisesRegex(ValueError, "回读与录音"):
            audition.render_review(self.catalog, self.sheet["batch"], self.root)

    def test_batch_binds_every_file_and_mapping(self):
        self.assertEqual(len(self.media), 1746)
        self.assertEqual(screening(self.catalog)["candidates"], 194)
        self.assertEqual(sum(v["first"] == "qwen" for v in self.layout.values()), 16)
        page = audition.page(self.sheet).decode()
        for term in (*CLONES, *PLAN, "N1-a", "回读", "transcribed", "sha256", str(self.root)):
            self.assertNotIn(term, page)
        for role in self.sheet["roles"]:
            gains = [v["files"][0]["volume"] for v in role["voices"]]
            self.assertGreater(min(gains), 0)
            self.assertLess(min(gains), max(gains))
            self.assertEqual(max(gains), 1)
        first = next(iter(self.catalog["narrator-01"].values()))
        first["reference"].info["sha256"] = "f"*64
        changed, _ = audition.manifest(self.catalog, self.layout)
        self.assertNotEqual(self.sheet["batch"], changed["batch"])
        self.layout["narrator-01"]["keys"].pop()
        with self.assertRaises(ValueError):
            audition.manifest(self.catalog, self.layout)

    def test_file_set_zip_and_tampering(self):
        folder = self.root/"test"
        media = dict(list(self.media.items())[:2])
        audition.package(folder, self.sheet, media)
        audition.archive(folder, self.root/"test.zip", self.sheet, media)
        with audition.ZipFile(self.root/"test.zip") as bundle:
            self.assertEqual({f.date_time for f in bundle.infolist()}, {(1980, 1, 1, 0, 0, 0)})
        with audition.ZipFile(self.root/"test.zip", "a") as bundle:
            bundle.comment = b"not anonymous"
        with self.assertRaisesRegex(ValueError, "匿名"):
            audition.check_archive(self.root/"test.zip", self.sheet, media)
        extra = folder/"private"
        extra.write_text("excluded")
        with self.assertRaises(ValueError):
            audition.check_files(folder, self.sheet, media)
        extra.unlink()
        (folder/next(iter(media))).write_bytes(b"altered")
        with self.assertRaises(ValueError):
            audition.check_files(folder, self.sheet, media)

    def test_no_mixing_incomplete_or_invalid_preferences(self):
        for change in (dict(batch="wrong"), dict(version=True), dict(reviewer=" "),
                       dict(cursor=False), dict(cursor=-1), dict(cursor=32), dict(hidden="key"),
                       dict(answers=self.report["answers"][:-1])):
            with self.assertRaises(ValueError):
                audition.validate(self.sheet, self.report | change)
        for edited in (dict(choice="H"), dict(choice=None), dict(note="a"*241),
                       dict(note="🎵"*121), dict(approved=True)):
            bad = copy.deepcopy(self.report)
            bad["answers"][0].update(edited)
            with self.assertRaises(ValueError):
                audition.validate(self.sheet, bad)
        second = copy.deepcopy(self.report)
        with self.assertRaises(ValueError):
            audition.compare(self.sheet, self.layout, self.report, second)
        second["reviewer"] = "风"
        for choice in ("", "again"):
            second["answers"][0]["choice"] = choice
            audition.validate(self.sheet, second)
            with self.assertRaises(ValueError):
                audition.compare(self.sheet, self.layout, self.report, second)
        second["answers"][0]["choice"] = "none"
        result = audition.compare(self.sheet, self.layout, self.report, second)
        self.assertFalse(result["preferences"][0]["agree"])
        self.assertIsNone(result["preferences"][0]["selections"][1]["candidate"])
        self.assertEqual(result["listeningAcceptance"], "pending")
        self.assertNotIn("scores", json.dumps(result))


if __name__ == "__main__":
    unittest.main()
