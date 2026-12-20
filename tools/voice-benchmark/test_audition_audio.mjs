// Decode the distributed files on a local page, without assigning listener preferences.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "@playwright/test";

const entry = pathToFileURL(resolve(process.argv[2])).href;
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ offline: true });
    const problems = [];
    page.on("request", request => {
      if (!request.url().startsWith("file:")) problems.push(request.url());
    });
    page.on("pageerror", error => problems.push(error.message));
    await page.goto(entry);
    const { count, unique, errors, total } = await page.evaluate(async () => {
      const sheet = JSON.parse(document.getElementById("set").textContent);
      const files = sheet.roles.flatMap(role => role.voices.flatMap(voice => voice.files));
      const errors = [];
      let next = 0;
      async function worker() {
        const audio = new Audio();
        audio.muted = true;
        audio.preload = "auto";
        for (;;) {
          const file = files[next++];
          if (!file) break;
          const result = await new Promise(resolve => {
            const timer = setTimeout(() => resolve("timeout"), 10000);
            const finish = error => { clearTimeout(timer); resolve(error); };
            audio.onloadeddata = () => {
              const delta = Math.abs(audio.duration * 1000 - file.ms);
              finish(delta <= 5 ? null : "duration " + delta);
            };
            audio.onerror = () => finish("media error " + audio.error?.code);
            audio.src = file.src;
            audio.load();
          });
          if (result) errors.push([file.src, result]);
          if (errors.length > 5) break;
        }
        audio.onerror = audio.onloadeddata = null;
        audio.removeAttribute("src");
        audio.load();
      }
      await Promise.all(Array.from({ length: 4 }, worker));
      return {
        count: files.length,
        unique: new Set(files.map(file => file.src)).size,
        total: files.reduce((sum, file) => sum + file.ms, 0),
        errors,
      };
    });
    assert.deepEqual(problems, []);
    assert.deepEqual(errors, []);
    assert.equal(count, unique);
    assert.equal(count, 1746);
    console.log(engine.name(), "decoded", count, "WAV files offline,", total, "ms");
  } finally {
    await browser.close();
  }
}
