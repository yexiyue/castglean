import copy
import unittest
from compare import compare


class Comparison(unittest.TestCase):
    def setUp(self):
        self.manifest = [dict(label=str(i), clips=[str(i)] * (1 if i < 4 else 8))
                         for i in range(8)]
        self.a = dict(reviewer="A", reviews=[
            dict(**group, ratings={"自然度": 4, "身份稳定性": 4, "角色适配": 5, "偏好备选": 3}, notes="")
            for group in copy.deepcopy(self.manifest)])
        self.b = copy.deepcopy(self.a)
        self.b["reviewer"] = "B"

    def test_flags_each_low_score(self):
        self.b["reviews"][4]["ratings"]["自然度"] = 3
        rows = compare(self.manifest, self.a, self.b)
        self.assertEqual(rows[4]["means"]["自然度"], 3.5)
        self.assertEqual(rows[4]["belowThreshold"], ["自然度"])
        self.assertEqual(rows[0]["choices"], [])

    def test_rejects_repeat_mismatch_and_incomplete(self):
        with self.assertRaises(ValueError):
            compare(self.manifest, self.a, dict(self.b, reviewer=" a "))
        for change in (dict(clips=["unrelated"]), dict(label="other"),
                       dict(ratings={"自然度": None}), dict(ratings={"自然度": True})):
            invalid = copy.deepcopy(self.b)
            invalid["reviews"][0].update(change)
            with self.assertRaises(ValueError):
                compare(self.manifest, self.a, invalid)
