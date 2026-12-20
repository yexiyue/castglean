import copy
import io
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import wave

import baseline
import blind
import inspection
from paired import SCRIPTS, digest, measure, write
from pilot import requests
import readback
import trial


def sample(ms, value=123, rate=24000):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setparams((1, 2, rate, 0, "NONE", ""))
        wav.writeframes(value.to_bytes(2, "little", signed=True) * (rate*ms//1000))
    return buf.getvalue()


class LocalReadback(unittest.TestCase):
    def test_preset_measurements_accept_stereo_without_changing_duration(self):
        for channels in [1, 2, 3]:
            buf = io.BytesIO()
            with wave.open(buf, "wb") as wav:
                wav.setparams((channels, 2, 48000, 0, "NONE", ""))
                wav.writeframes(b"\x00\x02"*channels*24000)
            raw = buf.getvalue()
            if channels == 3:
                with self.assertRaisesRegex(ValueError, "参数"):
                    baseline.measure(raw)
            else:
                info = baseline.measure(raw)
                self.assertEqual((info["ms"], info["channels"], info["peak"]), (500, channels, 512))
                self.assertEqual(info["sha256"], digest(raw))
        for broken in [sample(1000, 0), sample(1000, -32768), sample(1000)+b"tag", sample(1000)[:-4]]:
            with self.assertRaises(ValueError):
                baseline.measure(broken)

    def test_pairs_cannot_cross_candidate_or_script(self):
        row = dict(id="voxcpm-D1-a-short", expected="车到了", **readback.differences("车到了", "车到了"))
        for change in [dict(id="voxcpm-D1-b-short"), dict(expected="开车了")]:
            with self.assertRaisesRegex(ValueError, "对照样本"):
                inspection.card(row, None, None, ({**row, **change}, None))

    def test_normalization_and_review_buckets(self):
        for expected, actual, status in (
            ("她，叫林舟。", "她叫 林舟", 2),
            ("Ｅ１２", "e12", 2),
            ("她问林舟", "他问林周", 1),
            ("它和林舟", "他和林州", 1),
            ("她低声问", "他低一声问", 0),
            ("收好", "说好", 0), ("还早", "海藻", 0), ("岸上", "爱上", 0),
        ):
            with self.subTest(expected=expected):
                row = readback.differences(expected, actual)
                self.assertEqual(inspection.classify(row), status)
        row = readback.differences("她低声问", "他低一声问")
        self.assertEqual(row["edits"][-1], dict(op="insert", start=2, expected="", actual="一"))
        self.assertIn("疑似增读", row["flags"])

    def test_numeric_omission_and_reference_warnings(self):
        script = SCRIPTS["numbers"]
        for changed in ("", "林舟登上了三号列车。", script.replace("三号", "二号"),
                        script.replace("四十五", "五十")):
            row = readback.differences(script, changed)
            self.assertIn("复核时间和车次", row["flags"])
        self.assertIn("疑似漏读", readback.differences(script, "")["flags"])
        self.assertIn("识别为空", readback.differences(script, "")["flags"])
        self.assertIn("疑似串读参考", readback.differences("走吧", "穿过一片走吧", "穿过一片老槐树")["flags"])
        self.assertEqual(readback.differences(script, script, script)["flags"], [])

    def test_reader_cannot_change_input_order_or_claim_approval(self):
        source = dict(id="a", file="a.wav", text="你看。", sha256="pin")
        row = dict(id="a", file="a.wav", expected="你看。", sha256="pin", transcribed="你看")
        batch = [(source, None)]
        report = dict(kind="auxiliary_single_recognizer_readback", model=readback.MODEL,
                      revision="r", dual_model_qualification=False, listening_acceptance="pending",
                      rows=[row])
        validated, = readback.validate(batch, report, "r")
        self.assertNotIn("file", validated)
        self.assertEqual(validated["edits"], [])
        for change in (dict(revision="s"), dict(dual_model_qualification=True),
                       dict(listening_acceptance="passed"), dict(rows=[]), dict(rows=[row, row]),
                       dict(rows=[{**row, "sha256": "no"}]), dict(rows=[{**row, "expected": "你说"}])):
            with self.assertRaises(ValueError):
                list(readback.validate(batch, {**report, **change}, "r"))

    def test_report_rechecks_edits_hash_and_scope(self):
        source = dict(id="voxcpm-D1-d", file="a.wav", text="收好", sha256="s")
        row = dict(id=source["id"], sha256="s", expected="收好", transcribed="说好",
                   **readback.differences("收好", "说好"))
        report = dict(version=1, model=readback.MODEL, revision="rev", language="zh",
                      itn=False, listeningAcceptance="pending", rows=[row])
        with (patch.object(inspection, "verified", return_value={}),
              patch.object(inspection, "revision", return_value="rev"),
              patch.object(inspection, "clips", return_value=[(source, None)])):
            self.assertEqual(list(inspection.checked(Path("."), report)), [(row, Path("a.wav"))])
            for change in (dict(hostOnly="true"), dict(rows=[{**row, "flags": []}]),
                           dict(itn=True), dict(rows=[{**row, "sha256": "t"}]), dict(rows=[])):
                with self.assertRaises(ValueError):
                    list(inspection.checked(Path("."), {**report, **change}))
        with self.assertRaises(ValueError):
            list(readback.clips(Path("."), {}, None, host_only=True))

    def test_reserve_is_separate_and_has_one_pair(self):
        req, = requests("D1")
        self.assertEqual(req.split("|")[:2], ["D1-d", "29827"])
        layout = blind.new_layout(["D1-d"])
        self.assertEqual(set(layout), {"D1-d"})
        self.assertEqual(blind.takes_in({"items": [{"take": "D1-d"}] * 2}), ["D1-d"])
        self.assertEqual(inspection.label("voxcpm-D1-d", None)[1], "D1")
        self.assertIn("第 2 轮", inspection.label("qwen-voicedesign-c1-2-D2", "b")[2])


class ProjectRecordings(unittest.TestCase):
    def test_short_unit_is_not_an_eligible_reference_or_preview(self):
        short = sample(990)
        self.assertEqual(measure(short, 30, chapter=True)["ms"], 990)
        for limit in (15, 30, 60):
            with self.assertRaises(ValueError):
                measure(short, limit)
        for data in (sample(1, 0), sample(1, 32767), sample(0)):
            with self.assertRaises(ValueError):
                measure(data, 30, chapter=True)

    def test_pcm_delta_and_fixed_gaps(self):
        self.assertEqual(trial.preview_comparison(sample(990, -1), sample(990, -2)), 1)
        self.assertIsNone(trial.preview_comparison(sample(1000), sample(990)))
        parts = [sample(990, i) for i in range(1, 5)]
        result = trial.join(parts)
        self.assertEqual(measure(result, 60)["ms"], 4860)
        self.assertEqual(result[44:], (b"\0\0"*7200).join(data[44:] for data in parts))
        for bad in (parts[:3], [*parts[:3], sample(990, rate=8000)]):
            with self.assertRaises(ValueError):
                trial.join(bad)

    def test_parent_and_reopen_need_distinct_success_records(self):
        log = "\n".join([
            "four private v3 packages imported, replayed and byte-checked",
            "frozen shortlist and committed automatic route match for all four targets",
            "c1 preflight 2s", "four short previews using resolved clone references 15s",
            "c1 four library units adopted in 16s", "c2 preflight 2s",
            "c2 four library units adopted in 17s", "test result: ok. 1 passed",
            "offline restart preserved first chapter media ids and bytes",
            "test result: ok. 1 passed"])
        trial.check_restart(log)
        for line in log.splitlines():
            with self.assertRaises(ValueError):
                trial.check_restart(log.replace(line, "", 1))

    def test_reopen_report_validates_all_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            case = Path(tmp)
            summary = dict(designer="voxcpm", take="c", seconds=1, processRestart=True,
                           previews={"N1": {"sha256": digest(b"ok")}})
            changed = copy.deepcopy(summary)
            changed["previews"]["N1"]["sha256"] = digest(b"other")
            write(case/"report.json", summary)
            with patch.object(trial, "report", return_value=changed), self.assertRaises(ValueError):
                trial.checked_case(case, {}, case, "voxcpm")


if __name__ == "__main__":
    unittest.main()
