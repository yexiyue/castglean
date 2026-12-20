import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

from chapters import references, run


class TwoChapters(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source = Path(tmp.name)
        self.target = self.source / "run"
        ids = ["N1", "N2", "D1", "D2"]
        for key in ids:
            (self.source / (key + ".wav")).write_bytes(key.encode())
        (self.source / "references.tsv").write_text("".join(f"{key}\ttext\n" for key in ids))

    def test_rejects_duplicate_audio(self):
        (self.source / "D1.wav").write_bytes(b"N1")
        with self.assertRaisesRegex(ValueError, "重复"):
            references(self.source)

    def test_previous_recording_cannot_be_overwritten(self):
        def synthesize(*args, **options):
            self.assertEqual(options["env"]["HF_HUB_OFFLINE"], "1")
            for line in options["input"].decode().splitlines():
                path = self.target / (line.split("|")[0] + ".wav")
                with wave.open(str(path), "wb") as audio:
                    audio.setparams((1, 2, 24000, 0, "NONE", ""))
                    audio.writeframes(b"\x00\x01" * 240)
            if b"c2-" in options["input"]:
                (self.target / "c1-1-N1.wav").write_bytes(b"replacement")

        with patch("chapters.subprocess.run", side_effect=synthesize):
            with self.assertRaisesRegex(ValueError, "录音已变化"):
                run(self.source, self.target)
        self.assertNotIn("c2-", (self.target / "report.json").read_text())
