"""Private tones, invented decisions and local response bodies only."""
from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from mirror import mirror
from production import KEY, RIGHTS, digest
from release_review import review
from screened import ATTRIBUTION, PROBES, TERMS, evidence_hash
import selection
from test_voices import fixture
from voices import build, check, checked_catalog, encode

IDS = ["narrator-02", "young-f-05", "mature-f-02"]


def approved(key, i, pin):
    record, ref, preview = fixture(key, i)
    source = "fixture@" + "a"*40
    record["candidates"][0]["modelRevision"] = source
    config = {k: record["matrix"][0][k] for k in KEY}
    record.pop("checks")

    def readback(text, sha):
        return dict(expected=text, sha256=sha, transcribed=text, edits=[], flags=[])

    probes = {}
    for kind in PROBES:
        sha = digest(preview) if kind == "long" else digest((key+kind).encode())
        text = record["previewScript"] if kind == "long" else kind
        probes[kind] = dict(rate=24000, ms=1000, peak=1234, rmsDb=-22, sha256=sha, seconds=0.5,
                            script=text, readback=readback(text, sha))
    evidence = dict(configuration=config, referenceSha256=digest(ref), probes=probes)
    record.update(matrix=[dict(**config, status="tested", trial=evidence)],
                  license=dict(source=source, attribution=ATTRIBUTION, terms=TERMS),
                  referenceReadback=readback(record["transcript"], digest(ref)))
    record["approval"] = dict(decision="publisher-selection", selectionSha256=pin, terms=TERMS,
                              permissions=RIGHTS, authorizationSha256='f'*64, evidenceSha256=evidence_hash(record))
    return record, ref, preview


class SelectedEdition(unittest.TestCase):
    def test_cannot_substitute_a_decision_for_technical_or_rights_evidence(self):
        pin = "b"*64
        v, wav, preview = approved(IDS[0], 1, pin)
        with self.assertRaises((KeyError, ValueError)):
            review(v, wav, preview)
        with self.assertRaises(ValueError):
            review(v, wav, preview, selection_sha="c"*64)
        for change in (
            lambda r: r.pop("approval"),
            lambda r: r["approval"].update(permissions=[]),
            lambda r: r["proof"].update(cloning=""),
            lambda r: r["license"].update(terms="others"),
            lambda r: r["matrix"][0].update(status="passed"),
            lambda r: r["matrix"][0].update(means=[5]*3),
            lambda r: r["matrix"][0].update(device="gpu"),
            lambda r: r["matrix"][0]["trial"]["probes"].pop("short"),
            lambda r: r["matrix"][0]["trial"].update(referenceSha256="d"*64),
            lambda r: r["matrix"][0]["trial"]["probes"]["long"].update(script="changed"),
            lambda r: r["matrix"][0]["trial"]["probes"]["long"]["readback"].update(sha256="a"*64),
        ):
            record = deepcopy(v)
            change(record)
            if "approval" in record:
                record["approval"]["evidenceSha256"] = evidence_hash(record)
            with self.subTest(change=change), self.assertRaises(ValueError):
                review(record, wav, preview, selection_sha=pin)
        v["matrix"][0]["trial"]["probes"]["long"]["seconds"] = 17
        with self.assertRaisesRegex(ValueError, "证据"):
            review(v, wav, preview, selection_sha=pin)

    def test_unresolved_screening_difference_does_not_become_a_recommendation(self):
        pin = "b"*64
        v, ref, preview = approved(IDS[0], 1, pin)
        row = deepcopy(v["matrix"][0])
        row["device"] = row["trial"]["configuration"]["device"] = "metal"
        v["matrix"].append(row)
        probe = row["trial"]["probes"]["emotion"]
        probe["seed"] = 1
        probe["readback"]["edits"] = [dict(op="insert", expected="", actual="一")]

        def reviewed():
            v["approval"]["evidenceSha256"] = evidence_hash(v)
            return review(v, ref, preview, selection_sha=pin)["matrix"][1]

        with self.assertRaises(ValueError):
            reviewed()
        from screened import outcome
        row.update(outcome(row["trial"]))
        self.assertEqual(reviewed()["status"], "failed")
        retry = deepcopy(probe)
        retry["readback"]["edits"] = []
        retry["seed"] = 2
        retry["sha256"] = retry["readback"]["sha256"] = digest(b"second")
        probe["retry"] = retry
        row.update(outcome(row["trial"]))
        row.pop("reason")
        self.assertEqual(reviewed()["status"], "tested")
        retry["seed"] = 1
        with self.assertRaisesRegex(ValueError, "种子"):
            reviewed()

    def test_must_be_a_unique_ordered_subset(self):
        for invalid in ([], ["another"], IDS[::-1], IDS+IDS[:1]):
            with self.assertRaises(ValueError):
                selection.check_order("selected", invalid)
        rows = [selection.entry(approved(key, n, "b"*64)[0]) for n, key in enumerate(IDS, 1)]
        for key in ("asset", "referenceSha256", "previewSha256"):
            changed = deepcopy(rows)
            changed[1][key] = rows[0][key]
            with self.assertRaises(ValueError):
                selection.validate(dict(version=1, batch="a"*64, voices=changed))

    def test_edition_is_pinned_private_and_reimportable(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            staged = root / "records"
            staged.mkdir()
            selected = root / "selection.json"
            packages = root / "issued"
            data = [approved(key, i, "b"*64) for i, key in enumerate(IDS, 1)]
            entries = [selection.entry(v) for v, _, _ in data]
            selected.write_bytes(encode(dict(version=1, batch="f"*64, voices=entries)))
            pin = digest(selected.read_bytes())
            for record, ref, preview in data:
                record["approval"]["selectionSha256"] = pin
                for suffix, body in [(".json", encode(record)), (".wav", ref), (".preview.wav", preview)]:
                    (staged/(record["id"]+suffix)).write_bytes(body)

            def issue(frozen):
                return build(staged, packages, "selected", "1.0.0", "0.1.0", frozen=frozen)

            for invalid in (None, (selected, "0"*64)):
                with self.assertRaises(ValueError):
                    issue(invalid)
            extra = staged / "private.json"
            extra.write_text("private")
            with self.assertRaises(ValueError):
                issue((selected, pin))
            extra.unlink()
            first = staged/(IDS[0]+".json")
            original = first.read_bytes()
            first.write_bytes(encode(dict(json.loads(original), name="changed")))
            with self.assertRaisesRegex(ValueError, "冻结名单"):
                issue((selected, pin))
            first.write_bytes(original)
            sha = issue((selected, pin))
            catalog = check(packages, sha)
            self.assertEqual(ATTRIBUTION, "TaleTwill")
            stale = deepcopy(catalog)
            for item in stale["voices"]:
                item["license"].update(attribution="CastGlean", terms=TERMS.replace(ATTRIBUTION, "CastGlean"))
            data = encode(stale)
            with self.assertRaisesRegex(ValueError, "署名"):
                checked_catalog(data, digest(data))
            selection.match(entries, catalog["voices"])
            self.assertEqual(list(catalog["groups"].values()), [[IDS[2]], [IDS[0]], [IDS[1]]])
            raw = encode(catalog)
            for term in ("private-reviewer", "trial", "approval", "ratings", "means", "proof",
                         "transcribed", "selectionSha256", "private-proof"):
                self.assertNotIn(term.encode(), raw)
            for change in (dict(status="passed"), dict(means=[5, 5, 5]), dict(referenceMs=0)):
                changed = deepcopy(catalog)
                changed["voices"][0]["matrix"][0].update(change)
                data = encode(changed)
                with self.assertRaises(ValueError):
                    checked_catalog(data, digest(data))

            pub = "https://huggingface.co/datasets/test/fixture/resolve/"+"a"*40+"/"
            contents = {pub+p.relative_to(packages).as_posix(): p.read_bytes()
                        for p in packages.rglob("*") if p.is_file()}
            api = "https://huggingface.co/api/datasets/test/fixture/revision/"+"a"*40
            contents[pub+"LICENSE"] = (TERMS+"\n").encode()
            contents[api] = encode(dict(id="test/fixture", sha="a"*40, private=False, gated=False,
                                        disabled=False, siblings=[dict(rfilename=k[len(pub):])
                                                                  for k in contents]))
            with patch("mirror.read_public", side_effect=lambda url, _: contents[url]):
                self.assertEqual(mirror("test/fixture", "a"*40, sha, root/"mirror"), catalog)
                contents[pub+"LICENSE"] = b"other terms"
                with self.assertRaisesRegex(ValueError, "仓库许可"):
                    mirror("test/fixture", "a"*40, sha, root/"invalid")
                info = json.loads(contents[api])
                info["siblings"] = [item for item in info["siblings"] if item["rfilename"] != "LICENSE"]
                contents[api] = encode(info)
                with self.assertRaisesRegex(ValueError, "缺失"):
                    mirror("test/fixture", "a"*40, sha, root/"invalid")
                self.assertFalse((root/"invalid").exists())
