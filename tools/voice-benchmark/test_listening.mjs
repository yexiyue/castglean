// Opens only a local trial page. A partial QA draft is discarded with the browser.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [file, capture] = process.argv.slice(2);
assert(file, "Pass the private blind listening HTML path");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true, acceptDownloads: true });
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url()))
      problems.push("Unexpected external request");
  });
  page.setDefaultTimeout(8000);
  await page.goto(pathToFileURL(file).href);
  const button = (name) => page.getByRole("button", { name, exact: true });
  for (const [width, height, colorScheme] of [
    [1100, 850, "light"],
    [720, 520, "dark"],
    [375, 720, "light"],
  ]) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme });
    await button("短对白").click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("audio")].every((a) => a.duration > 0),
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    if (capture)
      await page.screenshot({
        path: path.join(capture, "trial-" + width + ".png"),
        fullPage: true,
      });
  }
  const players = page.locator("audio");
  assert.equal(await players.count(), 2);
  assert(
    (await players.evaluateAll((all) => all.map((a) => a.volume))).some(
      (v) => v < 1,
    ),
  );
  await page.locator("#balance").uncheck();
  assert.deepEqual(
    await players.evaluateAll((all) => all.map((a) => a.volume)),
    [1, 1],
  );
  await players.nth(0).evaluate((el) => el.play());
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.015,
  );
  await players.nth(1).evaluate((el) => el.play());
  assert(await players.nth(0).evaluate((el) => el.paused));
  await page.setViewportSize({ width: 860, height: 800 });
  assert.equal(await button("数字人名").count(), 0);
  await button("辨声").click();
  assert.equal(await players.count(), 3);
  await page.locator("#identify select").selectOption("unsure");
  assert(await page.locator("#identify select").isDisabled());
  for (const label of ["数字人名", "长旁白", "情绪转折", "参考原声"]) {
    await button(label).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("audio")].every((a) => a.duration > 0),
    );
  }
  await page.locator("#reviewer").fill("QA-draft");
  await page.getByLabel("A 备注").fill("导入进度测试");
  const title = await page.locator("h1").textContent();
  const groups = { 四声盲听: 12, 四模型盲听: 2, 补样盲听: 1 }[title];
  assert(groups);
  assert.equal(await page.title(), title + " · CastGlean");
  assert(await button("上一组").isDisabled());
  if (groups > 1) {
    await button("下一组").click();
    assert.equal(await page.getByLabel("A 备注").inputValue(), "");
    await button("上一组").click();
  } else {
    assert(await button("下一组").isDisabled());
  }
  assert.equal(await page.getByLabel("A 备注").inputValue(), "导入进度测试");
  const done = page.waitForEvent("download");
  await page.locator("#save").click();
  const download = await done;
  const report = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(report.reviews.length, groups);
  assert.equal(report.reviews[0].identity, "unsure");
  await page.reload();
  const load = page.locator("#load");
  await load.setInputFiles(await download.path());
  await page.getByText("已恢复这次听评的进度。").waitFor();
  assert.equal(await page.getByLabel("A 备注").inputValue(), "导入进度测试");
  await load.setInputFiles({
    name: "invalid.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ ...report, batch: "other" })),
  });
  await page.getByText(/无法导入/).waitFor();
  assert.equal(await page.getByLabel("A 备注").inputValue(), "导入进度测试");
  await download.delete();
  assert.deepEqual(problems, []);
  console.log(
    "Offline playback, switching, 3 viewports, themes, recognition, draft round-trip and rejection passed.",
  );
} finally {
  await browser.close();
}
