// Run only when replacing the eight original speech clips. CI needs no FFmpeg.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const waveforms = Array.from({ length: 8 }, (_, index) => {
  const source = fileURLToPath(new URL(`../public/demo/${index}.mp3`, import.meta.url));
  const pcm = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    source,
    "-ac",
    "1",
    "-ar",
    "8000",
    "-f",
    "s16le",
    "-",
  ]);
  const peaks = [];
  // 12 bars per second. Each bar is a peak from the decoded mono track.
  const samples = Math.round(8000 / 12);
  for (let start = 0; start < pcm.length; start += samples * 2) {
    let peak = 0;
    for (let i = start; i < Math.min(start + samples * 2, pcm.length); i += 2) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(i)));
    }
    peaks.push(Math.round(20 * Math.sqrt(peak / 32768)));
  }
  return peaks;
});
writeFileSync(new URL("../src/waveforms.json", import.meta.url), JSON.stringify(waveforms) + "\n");
