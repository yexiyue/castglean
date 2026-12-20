"""Run in the private output directory after inference."""
import array
import hashlib
from pathlib import Path
import wave

for source in sorted(Path.cwd().glob("*.txt")):
    for row in source.read_text().splitlines():
        name, voice, script, style = row.split("|")
        path = Path(name + ".wav")
        if not path.exists():
            print(name, "missing")
            continue
        with wave.open(str(path)) as audio:
            assert audio.getsampwidth() == 2 and audio.getnchannels() in (1, 2)
            rate = audio.getframerate()
            channels = audio.getnchannels()
            samples = array.array("h", audio.readframes(audio.getnframes()))
            assert len(samples) == audio.getnframes() * channels and any(samples)
        print(name, rate, channels, round(len(samples) / channels / rate, 3), max(map(abs, samples)),
              sum(abs(x) >= 32767 for x in samples), hashlib.sha256(path.read_bytes()).hexdigest())
