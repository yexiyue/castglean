// A single unscored QA draft. Keep it out of the production evidence.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [file, capture] = process.argv.slice(2);
assert(file, "Pass the private recognition HTML path");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true, acceptDownloads: true });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push(req.url());
  });
  await page.goto(pathToFileURL(file).href);
  const players = page.locator("audio");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const ready = () =>
    page.waitForFunction(() =>
      [...document.querySelectorAll("audio")].every((a) => a.duration > 0),
    );
  await ready();
  assert.equal(await players.count(), 5);
  assert(
    !/qwen|voxcpm|N1-c|D1-c/i.test(await page.locator("body").innerText()),
  );
  for (const [width, height, colorScheme] of [
    [1024, 760, "light"],
    [720, 530, "dark"],
    [375, 760, "light"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (capture)
      await page.screenshot({
        path: path.join(capture, "recognition-" + width + ".png"),
        fullPage: true,
      });
  }
  assert(
    (await players.evaluateAll((els) => els.map((a) => a.volume))).some(
      (x) => x < 1,
    ),
  );
  await page.locator("#balance").uncheck();
  assert(await players.evaluateAll((els) => els.every((a) => a.volume === 1)));
  await players.first().evaluate((a) => a.play());
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.015,
  );
  await players.last().evaluate((a) => a.play());
  await page.waitForFunction(() => document.querySelector("audio").paused);
  await button("分不清").click();
  await page.locator("#note").fill("仅验证恢复");
  await page.locator("#reviewer").fill("QA-draft");
  const done = page.waitForEvent("download");
  await button("导出进度").click();
  const download = await done;
  const report = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(report.answers.length, 32);
  assert.equal(report.answers.filter((r) => r.choice).length, 1);
  assert.equal(report.answers[0].choice, "unsure");
  await page.reload();
  const load = page.locator("#load");
  await load.setInputFiles(await download.path());
  await page.getByText("已恢复本批次进度。").waitFor();
  await button("上一题").click();
  assert.equal(await page.locator("#note").inputValue(), "仅验证恢复");
  assert.equal(await button("分不清").getAttribute("aria-pressed"), "true");
  await load.setInputFiles({
    name: "other.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...report, batch: "other" })),
  });
  await page.getByText(/无法导入/).waitFor();
  assert.equal(await page.locator("#note").inputValue(), "仅验证恢复");
  const anchors = new Set(),
    probes = new Set();
  for (let i = 0; i < 32; i++) {
    if (i > 0) await page.locator("#next").click();
    await ready();
    const ids = await players.evaluateAll((els) => {
      // Several WAVs have an identical silent tail. Compare the whole source.
      const seen = (window.qaRecordings ??= new Map());
      return els.map((a) => {
        if (!seen.has(a.src)) seen.set(a.src, seen.size);
        return seen.get(a.src);
      });
    });
    ids.slice(0, 4).forEach((id) => anchors.add(id));
    probes.add(ids[4]);
  }
  assert.equal(anchors.size, 16);
  assert.equal(probes.size, 32);
  assert.equal(new Set([...anchors, ...probes]).size, 48);
  assert(await page.locator("#next").isDisabled());
  await download.delete();
  assert.deepEqual(errors, []);
  console.log(
    "48 offline clips across 4 lineups, playback, volume, drafts, validation and 3 viewports passed.",
  );
} finally {
  await browser.close();
}
