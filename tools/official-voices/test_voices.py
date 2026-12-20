"""Artificial tones and fictional reviews exercise the gates only."""
import io
import json
import os
import subprocess
import tempfile
import unittest
import wave
import zipfile
from copy import deepcopy
from pathlib import Path

from production import CHECKS, LISTEN, RIGHTS, PILOT, PLAN, ROOT, digest
from release_review import review
from voices import compare_releases, build, check, checked_catalog, encode, descriptor


def tone(volume):
    stream = io.BytesIO()
    with wave.open(stream, "wb") as out:
        out.setparams((1, 2, 24000, 0, "NONE", ""))
        out.writeframes(bytes([0, volume, 0, 256-volume]) * 12000)
    return stream.getvalue()


def fixture(key, n):
    ref, preview = tone(n), tone(n+64)
    v = json.loads((ROOT / "template.json").read_text())
    gender = "女" if "-f-" in key or key == "special-02" else "男"
    age = "成熟" if key.startswith("mature-") else "青年"
    if key in ("special-01", "special-02"):
        age = "老年"
    v.update(id=key, asset="test-"+key, name=key, gender=gender, age=age, pitch="中",
             timbre=PLAN[key], tags=["普通话"], transcript="测试", previewScript="试听",
             engine="fixture", reviewer="private-reviewer", selected="a",
             referenceSha256=digest(ref), previewSha256=digest(preview),
             proof=dict.fromkeys(RIGHTS, "private-proof"), checks=dict.fromkeys(CHECKS, True),
             license=dict(source="synthetic", attribution="fixture", terms="testing only"))
    for i, (c, name) in enumerate(zip(v["candidates"], "abc")):
        c.update(id=name, modelRevision="fixture", parameters="default", script="测试",
                 design="fixture", decision="test", referenceSha256=digest(tone(n+32*i)))
    row = v["matrix"][0]
    row.update(engine="fixture", model="mock", revision="1", language="zh", device="cpu",
               use="clone", status="passed", checks=dict.fromkeys(LISTEN, True),
               minMs=1000, maxMs=5000, rates=[24000])
    for r, name in zip(row["ratings"], "xy"):
        r.update(reviewer=name, scores=[4, 4, 4])
    v["matrix"].extend([dict(row, device="other", status="untested"),
                        dict(row, device="failed", status="failed", reason="drift")])
    return v, ref, preview


def package_file(directory, key):
    return directory / "voices" / key.rsplit("-", 1)[0] / (key + ".voice")


class Gates(unittest.TestCase):
    def test_technical_rejections_stay_private_and_never_count_as_candidates(self):
        v, ref, preview = fixture(PILOT[0], 1)
        rejected = dict(v["candidates"][0], id="d", technicalRejection="削波",
                        referenceSha256=None, rawSha256=digest(tone(100)))
        v["candidates"].append(rejected)
        public = review(v, ref, preview)
        self.assertNotIn("candidates", public)
        for change in (
            {"rawSha256": None}, {"rawSha256": "invalid"}, {"technicalRejection": ""},
        ):
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "技术失败"):
                review(dict(v, candidates=v["candidates"][:-1]+[{**rejected, **change}]), ref, preview)
        with self.assertRaisesRegex(ValueError, "入选"):
            review(dict(v, selected="d"), ref, preview)
        del v["candidates"][2]
        with self.assertRaisesRegex(ValueError, "至少三"):
            review(v, ref, preview)

    def test_same_script_needs_distinct_recordings_and_the_selected_reference(self):
        for change in [
            lambda v: v.update(selected="b"),
            lambda v: v["candidates"][1].update(referenceSha256=v["referenceSha256"]),
            lambda v: v["candidates"][0].pop("referenceSha256"),
            lambda v: v["candidates"][1].update(referenceSha256="not-a-digest"),
        ]:
            v, ref, preview = fixture(PILOT[0], 1)
            change(v)
            with self.assertRaisesRegex(ValueError, "候选|入选"):
                review(v, ref, preview)

    def test_profile_and_clone_route_must_match_the_plan(self):
        for key, changes in [
            ("young-f-01", {"gender": "男"}),
            ("mature-m-03", {"age": "青年"}),
            ("mature-f-03", {"gender": "男声"}),
            ("young-m-01", {"age": "成熟"}),
            ("narrator-02", {"timbre": "低沉"}),
            ("special-04", {"timbre": "活泼"}),
        ]:
            with self.subTest(slot=key):
                v, ref, preview = fixture(key, 1)
                v.update(changes)
                with self.assertRaisesRegex(ValueError, "分组|制作表"):
                    review(v, ref, preview)
        for changes in [{"use": "design"}, {"device": "unknown-device"}]:
            v, ref, preview = fixture(PILOT[0], 1)
            v["matrix"][0].update(changes)
            with self.assertRaisesRegex(ValueError, "克隆"):
                review(v, ref, preview)
        v, ref, preview = fixture("mature-f-03", 1)
        v.update(age="中年", gender="女声", timbre="清晰", tags=["普通话", PLAN[v["id"]]])
        v["matrix"][0].update(device="metal")
        self.assertEqual(review(v, ref, preview)["gender"], "女声")

    def test_rights(self):
        for key in RIGHTS:
            v, ref, preview = fixture(PILOT[0], 1)
            del v["proof"][key]
            with self.assertRaisesRegex(ValueError, key):
                review(v, ref, preview)

    def test_quality(self):
        for change in [
            lambda v: v["matrix"][0]["ratings"][0].update(scores=[3, 5, 5]),
            lambda v: v["matrix"][0]["ratings"][0].update(reviewer="y"),
            lambda v: v["matrix"][0]["checks"].update(noLeak=False),
            lambda v: v["matrix"][0].update(rates=[16000]),
            lambda v: v.update(previewIndex=1),
            lambda v: v["candidates"].pop(),
            lambda v: v.update(referenceSha256="changed"),
            lambda v: v["checks"].update(transcript=False),
        ]:
            v, ref, preview = fixture(PILOT[0], 1)
            change(v)
            with self.assertRaises(ValueError):
                review(v, ref, preview)

    def test_full_rehearsal(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            for i, key in enumerate(PLAN, 1):
                for suffix, data in zip((".json", ".wav", ".preview.wav"), fixture(key, i)):
                    (source / (key + suffix)).write_bytes(encode(data) if isinstance(data, dict) else data)
            snapshots = []
            pins = {}
            for stage in ["pilot", "full"]:
                output = source / stage
                history = [(source/"pilot", pins["pilot"])] if stage == "full" else []
                pin = build(source, output, stage, "1.0.0-" + stage, "0.1.0", history)
                pins[stage] = pin
                snapshots.append(check(output, pin))
            previous, current = snapshots
            compare_releases(previous, current)
            self.assertEqual(len(current["groups"]), 6)
            self.assertEqual({p.name for p in (source/"full").iterdir()},
                             {"catalog.json", "quality.json", "voices"})
            self.assertEqual({p.name for p in (source/"full/voices").iterdir()},
                             {"narrator", "young-f", "young-m", "mature-f", "mature-m", "special"})
            if os.environ.get("CASTGLEAN_TEST_VOICE_HOST") == "1":
                # Feed the builder's exact bytes and independently returned pins to
                # the desktop reader. Never enable a release or write to a user library.
                name = "voices::official::tests::rehearsal::production_round_trip"
                result = subprocess.run(
                    ["cargo", "test", "--lib", name, "--", "--ignored", "--exact"],
                    cwd=ROOT.parents[1] / "src-tauri",
                    env=dict(os.environ, CASTGLEAN_TEST_SNAPSHOT_DIR=str(source.resolve()),
                             CASTGLEAN_TEST_PILOT_SHA=pins["pilot"],
                             CASTGLEAN_TEST_FULL_SHA=pins["full"]),
                    stdout=subprocess.PIPE, text=True)
                self.assertEqual(result.returncode, 0, result.stdout)
                self.assertIn(f"test {name} ... ok", result.stdout)
            for key in PILOT:
                self.assertEqual(package_file(source/"pilot", key).read_bytes(),
                                 package_file(source/"full", key).read_bytes())
            for field in ("assetDigest", "fingerprint"):
                changed = deepcopy(current)
                changed["voices"][0][field] = "different"
                with self.assertRaisesRegex(ValueError, "复用原包"):
                    compare_releases(previous, changed)
            changed = deepcopy(current)
            changed["voices"][0]["files"]["package"]["sha256"] = "0"*64
            with self.assertRaisesRegex(ValueError, "复用原包"):
                compare_releases(previous, changed)
            self.assertEqual(len(current["voices"]), 32)
            # Check metadata before fetching the files, even with a matching new pin.
            for key, field, value in [
                ("young-f-01", "gender", "男"),
                ("mature-m-02", "age", "青年"),
                ("special-03", "timbre", "清冷"),
            ]:
                broken = deepcopy(current)
                next(v for v in broken["voices"] if v["id"] == key)[field] = value
                raw = encode(broken)
                with self.assertRaisesRegex(ValueError, "分组|制作表"):
                    checked_catalog(raw, digest(raw))
            for voice in current["voices"]:
                with zipfile.ZipFile(source / "full" / voice["files"]["package"]["path"]) as package:
                    manifest = json.loads(package.read("manifest.json"))
                self.assertEqual(manifest["format"], "talechime/voice-bundle/3")
                asset, = manifest["assets"]
                self.assertEqual(asset["fingerprint"], voice["fingerprint"])
                self.assertEqual(asset["asset_digest"], voice["assetDigest"])
                self.assertNotIn("initial_reference", asset)
            for field in ("referenceSha256", "asset", "transcriptSha256"):
                changed = deepcopy(current)
                changed["voices"][0][field] = "different"
                with self.assertRaises(ValueError):
                    compare_releases(previous, changed)
            package = package_file(source/"full", PILOT[0])
            package.write_bytes(b"broken")
            with self.assertRaises(ValueError):
                check(source / "full", pin)
            self.assertEqual(check(source / "pilot", pins["pilot"]), previous)

    def test_snapshot(self):
        self.assertEqual(len(PLAN), 32)
        with tempfile.TemporaryDirectory() as tmp:
            source = Path(tmp)
            output = source / "snapshot"
            for i, key in enumerate(PILOT, 1):
                for suffix, data in zip((".json", ".wav", ".preview.wav"), fixture(key, i)):
                    (source / (key+suffix)).write_bytes(encode(data) if isinstance(data, dict) else data)
            pin = build(source, output, "pilot", "1.0.0-test", "0.1.0")
            # Even a byte-identical reissue needs the current production checks.
            previous = [(os.path.relpath(output), pin)]
            next_dir = source/"next"
            with self.assertRaisesRegex(ValueError, "目录摘要"):
                build(source, next_dir, "pilot", "1.0.1", "0.1.0", [(output, "0"*64)])
            document = source/(PILOT[0]+".json")
            record = json.loads(document.read_bytes())
            document.write_bytes(encode({**record, "proof": {}}))
            with self.assertRaisesRegex(ValueError, RIGHTS[0]):
                build(source, next_dir, "pilot", "1.0.1", "0.1.0", previous)
            self.assertFalse(next_dir.exists())
            record["license"]["attribution"] = "revised attribution"
            document.write_bytes(encode(record))
            updated = build(source, next_dir, "pilot", "1.0.1", "0.1.0", previous)
            reissue = check(next_dir, updated)
            self.assertEqual(reissue["voices"][0]["license"]["attribution"], "revised attribution")
            for key in PILOT:
                self.assertEqual(package_file(output, key).read_bytes(), package_file(next_dir, key).read_bytes())
            catalog = output / "catalog.json"
            original = json.loads(catalog.read_bytes())
            self.assertEqual(digest(catalog.read_bytes()), pin)
            self.assertEqual(len(list(output.glob("voices/*/*.voice"))), 4)
            for file in output.rglob("*"):
                if file.is_file():
                    self.assertNotIn(b"private-", file.read_bytes())
            group = output / "voices/narrator"
            for extra in (output/"private.json", output/"voices/unlisted", group/"retired.voice"):
                extra.write_bytes(b"unexpected")
                with self.assertRaises(ValueError):
                    check(output, pin)
                extra.unlink()
            if os.name != "nt":
                relocated = source/"relocated"
                group.rename(relocated)
                group.symlink_to(relocated, target_is_directory=True)
                with self.assertRaises(ValueError):
                    check(output, pin)
                group.unlink()
                relocated.rename(group)
            with self.assertRaisesRegex(ValueError, "目录摘要"):
                check(output, "0"*64)
            for mutate in [
                lambda c: c.update(stage="full"),
                lambda c: c.update(private="internal"),
                lambda c: c["voices"][0].update(proof="private"),
                lambda c: c["voices"][0]["matrix"][0].update(reviewer="private"),
                lambda c: c.update(version=2),
                lambda c: c["voices"][0].update(asset=c["voices"][1]["asset"]),
                lambda c: c["voices"][0]["files"]["package"].update(path="../escape"),
                lambda c: c["voices"][0]["license"]["permissions"].pop(),
                lambda c: c["voices"][0].update(fingerprint="0"*64),
            ]:
                changed = deepcopy(original)
                mutate(changed)
                catalog.write_bytes(encode(changed))
                with self.assertRaises(ValueError):
                    check(output, digest(catalog.read_bytes()))
            catalog.write_bytes(encode(original))
            package = package_file(output, PILOT[0])
            other = package_file(output, PILOT[1])
            first = package.read_bytes()
            package.write_bytes(other.read_bytes())
            other.write_bytes(first)
            original["voices"][1]["files"]["package"] = descriptor(output, other)
            original["voices"][0]["files"]["package"] = descriptor(output, package)
            catalog.write_bytes(encode(original))
            with self.assertRaisesRegex(ValueError, "package identity mismatch"):
                check(output, digest(catalog.read_bytes()))
            pin = digest(catalog.read_bytes())
            package.write_bytes(b"broken")
            with self.assertRaisesRegex(ValueError, "摘要"):
                check(output, pin)
            with self.assertRaisesRegex(ValueError, "摘要"):
                build(source, source/"invalid", "pilot", "1.0.2", "0.1.0", [(output, pin)])
