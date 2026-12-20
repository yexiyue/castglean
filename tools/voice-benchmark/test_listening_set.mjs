// Check that the private index opens exactly the six local pages and validates partial progress.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [file, capture] = process.argv.slice(2);
assert(file, "Pass the offline reviewer index");
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    offline: true,
    acceptDownloads: true,
  });
  const errors = [];
  context.on("page", (page) =>
    page.on("pageerror", (e) => errors.push(e.message)),
  );
  context.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push(req.url());
  });
  const page = await context.newPage();
  await page.goto(pathToFileURL(file).href);
  const links = page.getByRole("link");
  assert.equal(await links.count(), 6);
  const drafts = [];
  for (let i = 0; i < 6; ++i) {
    const opened = context.waitForEvent("page");
    await links.nth(i).click();
    const trial = await opened;
    await trial.waitForLoadState("domcontentloaded");
    await trial.waitForFunction(
      () => document.querySelector("audio")?.duration > 0,
    );
    assert.equal(trial.url(), new URL(i + 1 + "/index.html", page.url()).href);
    assert(
      !/Qwen|VoxCPM|MOSS|Kokoro|参考来源|设计来源|回读/.test(
        await trial.locator("body").innerText(),
      ),
    );
    await trial.locator("#reviewer").fill("QA-draft");
    const event = trial.waitForEvent("download");
    await trial.locator("#save").click();
    const download = await event;
    drafts.push({
      name: download.suggestedFilename(),
      mimeType: "application/json",
      buffer: await readFile(await download.path()),
    });
    await download.delete();
    await trial.close();
  }
  const files = page.locator("#files");
  const bundle = page.locator("#bundle");
  await files.setInputFiles(drafts);
  await page.getByText(/已核对.*6 份文件/).waitFor();
  assert(await bundle.isHidden());
  assert.deepEqual(await page.locator("li output").allTextContents(), [
    "0 / 2",
    "0 / 12",
    "0 / 1",
    "0 / 12",
    "0 / 1",
    "0 / 32",
  ]);
  const altered = (changes) => ({
    ...drafts[0],
    buffer: Buffer.from(
      JSON.stringify({ ...JSON.parse(drafts[0].buffer), ...changes }),
    ),
  });
  // Test-only answers explicitly reject all candidates. Discard the temporary
  // download immediately, never copy it into the private reviewer folder.
  const complete = drafts.map((file) => {
    const report = JSON.parse(file.buffer);
    for (const row of report.reviews ?? []) {
      row.identity = "unsure";
      row.preference = "neither";
      for (const side of ["A", "B"]) {
        Object.assign(row[side], { checked: true, scores: [1, 1, 1] });
      }
    }
    for (const row of report.answers ?? []) row.choice = "unsure";
    return { ...file, buffer: Buffer.from(JSON.stringify(report)) };
  });
  const extra = JSON.parse(complete[0].buffer);
  extra.private_source = "not part of the review";
  extra.reviews[0].A.private_path = "omit this too";
  await files.setInputFiles([altered(extra), ...complete.slice(1)]);
  await bundle.waitFor();
  const saved = page.waitForEvent("download");
  await bundle.click();
  const combined = await saved;
  const record = JSON.parse(await readFile(await combined.path(), "utf-8"));
  await combined.delete();
  assert.deepEqual(record, {
    kind: "castglean_listening_set",
    version: 1,
    reviewer: "QA-draft",
    reports: complete.map((file) => JSON.parse(file.buffer)),
  });
  const swapped = structuredClone(record.reports[0].reviews);
  swapped[0].clips.A.short.sha256 = "0".repeat(64);
  for (const [input, warning] of [
    [[altered({ reviews: swapped }), ...complete.slice(1)], "录音摘要"],
    [[drafts[1], drafts[1]], "同一批次"],
    [[altered({ reviewer: "Other" }), drafts[1]], "同一位评审"],
    [[altered({ batch: "other" })], "其他批次"],
    [[altered({ reviews: [] })], "题目"],
  ]) {
    await files.setInputFiles(input);
    await page.getByText(new RegExp(warning)).waitFor();
    assert(await bundle.isHidden());
    assert.equal(
      await page.locator("li output").last().textContent(),
      "已填完",
    );
  }
  await page.locator("#clear").click();
  for (const [width, height, colorScheme] of [
    [960, 854, "light"],
    [720, 520, "dark"],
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
        path: path.join(capture, "index-" + width + ".png"),
        fullPage: true,
      });
  }
  assert.deepEqual(errors, []);
  console.log(
    "6 offline links, draft round trip, combined download, reviewer, clip and batch checks, 3 viewports passed.",
  );
} finally {
  await browser.close();
}
