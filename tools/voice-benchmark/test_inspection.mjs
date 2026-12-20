// Exercise the private report offline. No recording is sent to a server.
import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [file, capture] = process.argv.slice(2);
assert(file, "Pass the local inspection HTML path");
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ offline: true });
  const problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url()))
      problems.push("Unexpected external request");
  });
  page.setDefaultTimeout(10000);
  await page.goto(pathToFileURL(file).href);
  const rows = page.locator("article:visible");
  const chapters = page.locator("#chapters audio:visible");
  await page.waitForFunction(
    () => document.querySelector("audio").duration > 0,
  );
  const play = async (player) => {
    await player.evaluate((el) => el.play());
    await page.waitForFunction(
      (el) => el.currentTime > 0.01,
      await player.elementHandle(),
    );
  };
  const tabs = page.locator("#tabs button");
  const counts = (await tabs.allTextContents()).map((value) =>
    Number(value.split(" ").at(-1)),
  );
  assert.equal(await rows.count(), counts[0]);
  assert.equal(
    await page.locator("article").count(),
    counts.reduce((a, b) => a + b, 0),
  );
  for (const [width, height, colorScheme] of [
    [1100, 850, "light"],
    [720, 620, "dark"],
    [375, 730, "light"],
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
        path: path.join(capture, "inspection-" + width + ".png"),
      });
  }
  if (await chapters.count()) {
    assert.equal(await chapters.count(), 4);
    await play(chapters.first());
    await page.locator("#speed").selectOption(".7");
    assert.equal(await chapters.first().evaluate((el) => el.playbackRate), 0.7);
    const take = page.locator("#take");
    if (await take.count()) {
      const first = page.locator('[data-take="a"] audio').first();
      await take.selectOption("b");
      assert(await first.evaluate((el) => el.paused));
      assert(await first.isHidden());
      await take.selectOption("c");
      assert.equal(await chapters.count(), 4);
      await play(chapters.nth(1));
    }
  }
  const players = rows.first().locator("audio");
  await play(players.first());
  assert(await chapters.evaluateAll((all) => all.every((el) => el.paused)));
  await page.locator("#speed").selectOption(".85");
  assert.equal(await players.first().evaluate((el) => el.playbackRate), 0.85);
  if ((await players.count()) === 2) {
    await play(players.last());
    assert(await players.first().evaluate((el) => el.paused));
    assert.equal(await players.last().evaluate((el) => el.playbackRate), 0.85);
  }
  for (const [i, count] of counts.entries()) {
    await tabs.nth(i).click();
    assert.equal(await rows.count(), count);
    assert(
      await page
        .locator("audio")
        .evaluateAll((all) => all.every((el) => el.paused)),
    );
  }
  const role = page.locator("#role");
  const filter =
    (await role.getAttribute("aria-label")) === "文稿" ? "long" : "D1";
  await role.selectOption(filter);
  await page.locator("#engine").selectOption("voxcpm");
  assert((await rows.count()) > 0);
  assert(
    await rows.evaluateAll(
      (all, value) =>
        all.every(
          (el) => el.dataset.role === value && el.dataset.engine === "voxcpm",
        ),
      filter,
    ),
  );
  await tabs.first().click();
  assert.equal(
    await rows.count(),
    Number((await tabs.first().textContent()).split(" ").at(-1)),
  );
  await role.selectOption("");
  await page.locator("#engine").selectOption("");
  assert.equal(await rows.count(), counts[0]);
  assert.deepEqual(problems, []);
  console.log("Offline inspection passed", counts);
} finally {
  await browser.close();
}
