import copy
import json
import unittest

import recognition as rec


def fixture():
    order = rec.new_order("c")
    outputs = {}
    for g in order:
        rows = outputs.setdefault(g["clone"], {"items": []})["items"]
        for name in g["names"]:
            files = {kind: dict(sha256=rec.digest((g["clone"] + name + kind).encode()), rmsDb=-21)
                     for kind in (rec.ANCHOR, *rec.PROBES)}
            rows.append(dict(key=name, probes=files))
    return order, outputs


def answer(sheet, key, name):
    rows = []
    for group, private in zip(sheet["groups"], key):
        for clip, choice in zip(group["questions"], private["answers"]):
            rows.append(dict(id=clip["id"], choice=choice, note=""))
    return dict(version=1, batch=sheet["batch"], reviewer=name, answers=rows)


class Recognition(unittest.TestCase):
    def test_same_gender_lineups_hide_key_and_cover_every_probe_once(self):
        order, results = fixture()
        sheet, key, files = rec.arrange("c", order, results)
        self.assertEqual(len(files), 48)
        self.assertEqual(len(key), 4)
        public = json.dumps(sheet)
        for hidden in ("qwen", "voxcpm", "N1-c", "D1-c", "answers", "labels"):
            self.assertNotIn(hidden, public)
        for group, private in zip(sheet["groups"], key):
            self.assertEqual(sorted(private["answers"]), sorted("ABCD"*2))
            self.assertEqual(len(group["anchors"]), 4)
            for question, choice in zip(group["questions"], private["answers"]):
                self.assertEqual(files[question["id"]][1], private["labels"][choice])
        self.assertEqual(sheet["batch"], rec.arrange("c", order, results)[0]["batch"])
        order[0]["names"].reverse()
        self.assertNotEqual(sheet["batch"], rec.arrange("c", order, results)[0]["batch"])

    def test_reject_missing_duplicate_changed_or_rejected_media(self):
        for kind in ("missing", "queries", "rejected", "duplicate"):
            order, results = fixture()
            rows = results["qwen"]["items"]
            if kind == "missing":
                order.pop()
            elif kind == "queries":
                order[0]["tests"][0] = order[0]["tests"][1]
            elif kind == "rejected":
                rows[0]["probes"]["short"]["rejected"] = "failed"
            else:
                rows[0]["probes"]["short"] = rows[1]["probes"]["short"]
            with self.subTest(kind=kind), self.assertRaises(ValueError):
                rec.arrange("c", order, results)

    def test_confusion_and_uncertainty_recorded_without_approval(self):
        sheet, key, _ = rec.arrange("c", *fixture())
        left, right = [answer(sheet, key, n) for n in ("one", "two")]
        left["answers"][0]["choice"] = "unsure"
        second = right["answers"][1]
        second["choice"] = next(c for c in rec.LABELS if c != second["choice"])
        rows = rec.compare(sheet, key, left, right)["questions"]
        self.assertEqual(sum(r["needsReview"] for r in rows), 2)
        self.assertIsNone(rows[0]["responses"][0]["identified"])
        self.assertEqual(rows[1]["responses"][1]["identified"], key[0]["labels"][second["choice"]])
        self.assertTrue(all("passed" not in row for row in rows))

    def test_refuse_same_reviewer_other_batch_incomplete_or_reordered(self):
        sheet, key, _ = rec.arrange("c", *fixture())
        left, right = [answer(sheet, key, n) for n in ("one", "two")]
        for mutate in (lambda r: r.update(reviewer=" ONE "), lambda r: r.update(batch="other"),
                       lambda r: r["answers"].pop(), lambda r: r["answers"].reverse(),
                       lambda r: r["answers"][0].update(choice=""),
                       lambda r: r["answers"][0].update(note="a"*301)):
            changed = copy.deepcopy(right)
            mutate(changed)
            with self.assertRaises(ValueError):
                rec.compare(sheet, key, left, changed)
