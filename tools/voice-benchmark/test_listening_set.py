import copy
import unittest

import blind
import listening_set
import recognition
import test_paired
import test_recognition


class PrivateListeningSet(unittest.TestCase):
    def setUp(self):
        # Synthetic data only. No reviewer records are ever written to disk.
        self.expected, self.reports = [], []
        for i, clone in enumerate([None, "qwen", "qwen", "voxcpm", "voxcpm"]):
            layout = blind.new_layout()
            fixture = test_paired.fixture()
            for m in fixture["items"]:
                m["probes"]["numbers"]["sha256"] = f'{i}-{m["key"]}'
            sheet, key = blind.manifest(fixture, layout)
            self.expected.append((sheet, key, blind.compare, clone))
            for name in ("left", "right"):
                vote = dict(scores=[4, 4, 4], checked=True, flags=[], note="")
                reviews = [dict(take=g["take"], x=g["x"], clips=g["clips"],
                                identity=layout[g["take"]]["test"], preference="tie",
                                A=vote, B=vote) for g in sheet["groups"]]
                self.reports.append(dict(version=1, reviewer=name, batch=sheet["batch"], reviews=reviews))
        sheet, key, _ = recognition.arrange("c", *test_recognition.fixture())
        self.expected.append((sheet, key, recognition.compare, None))
        self.reports.extend(test_recognition.answer(sheet, key, n) for n in ("left", "right"))

    def test_independent_records_can_arrive_out_of_order(self):
        result = listening_set.assess(self.expected, list(reversed(self.reports)))
        self.assertEqual(len(result["batches"]), 6)
        self.assertEqual(set(result["reviewers"]), {"left", "right"})
        self.assertEqual(result["kind"], "private_listening_review_only")
        self.assertTrue(all(not row["issues"] for b in result["batches"]
                            for row in b.get("candidates", [])))

    def personal_files(self):
        return [dict(version=1, kind="castglean_listening_set", reviewer=name,
                     reports=[copy.deepcopy(row) for row in reversed(self.reports)
                              if row["reviewer"] == name]) for name in ("left", "right")]

    def test_one_file_per_person_yields_the_same_result_as_six(self):
        self.assertEqual(listening_set.assess(self.expected, self.personal_files()),
                         listening_set.assess(self.expected, self.reports))

    def test_combining_batches_cannot_override_frozen_answers(self):
        for mutate in (lambda a: a[0].update(reviewer="other"),
                       lambda a: a[0].update(kind="approved"),
                       lambda a: a[0].update(version=True),
                       lambda a: a[0]["reports"].pop(),
                       lambda a: a[0]["reports"][0].update(reviewer="right"),
                       lambda a: a[0]["reports"][0]["answers"][0].update(choice=""),
                       lambda a: a[0]["reports"][1]["reviews"][0]["A"].update(scores=[5]),
                       lambda a: a[0]["reports"][1]["reviews"][0].update(clips={}),
                       lambda a: a[0]["reports"][1].update(batch=a[0]["reports"][0]["batch"]),
                       lambda a: a.__setitem__(1, a[0]),
                       lambda a: a.append(self.reports[0])):
            records = self.personal_files()
            mutate(records)
            with self.assertRaises(ValueError):
                listening_set.assess(self.expected, records)

    def test_confusion_marks_both_voices_only_for_the_affected_clone(self):
        actual = self.expected[-1][1][0]
        answer = self.reports[-1]["answers"][0]
        old = answer["choice"]
        answer["choice"] = next(option for option in "ABCD" if option != old)
        voices = {actual["labels"][letter] for letter in (old, answer["choice"])}
        result = listening_set.assess(self.expected, self.reports)
        flagged = {(b.get("clone"), row["key"]) for b in result["batches"]
                   for row in b.get("candidates", []) if row.get("confusions")}
        self.assertEqual(flagged, {(actual["clone"], name) for name in voices})

    def test_missing_duplicate_third_reviewer_and_partial_drafts_are_rejected(self):
        for mutate in (lambda r: r.pop(), lambda r: r[0].update(reviewer=" RIGHT "),
                       lambda r: r[-1].update(reviewer="other"), lambda r: r[0].update(batch="blind"),
                       lambda r: r[2]["reviews"][0].update(identity=""),
                       lambda r: r[-1]["answers"][0].update(choice="")):
            records = copy.deepcopy(self.reports)
            mutate(records)
            with self.assertRaises(ValueError):
                listening_set.assess(self.expected, records)
