// Production-only follow-up after blind listening. No scores or choices are written.
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { chromium, webkit } from "@playwright/test";

const [entry] = process.argv.slice(2);
assert(entry, "Pass the private post-listening.html file");
for (const engine of [chromium, webkit]) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({ offline: true });
    page.setDefaultTimeout(8000);
    const problems = [];
    page.on("request", request => {
      const source = new URL(request.url());
      // WebKit may create a local blob for its built-in audio controls.
      if (source.protocol !== "file:" && source.protocol !== "blob:") problems.push(source.protocol);
    });
    page.on("pageerror", error => problems.push(error.message));
    await page.goto(pathToFileURL(entry).href);
    const get = id => page.locator("#" + id);
    const list = get("list").getByRole("button");
    const ready = async () => {
      await page.waitForFunction(() => document.querySelector("audio").readyState >= 1);
      assert.equal(await get("error").isVisible(), false);
      return page.locator("audio").evaluate(media => media.currentSrc);
    };
    assert.equal(await list.count(), 71);
    assert.equal(await get("level").inputValue(), "重点复听");
    await get("level").selectOption("");
    assert.equal(await list.count(), 1746);
    assert.equal(await get("slot").locator("option").count(), 33);
    await get("slot").selectOption({ index: 1 });
    assert([54, 72].includes(await list.count()));
    await list.nth(1).click();
    const first = await ready();
    const script = await get("expected").innerText();
    const selected = await get("count").innerText();
    await get("pair").click();
    assert.notEqual(await ready(), first);
    assert.equal(await get("expected").innerText(), script);
    await get("pair").click();
    assert.equal(await ready(), first);
    assert.equal(await get("count").innerText(), selected);
    await get("back").click();
    assert.equal(await get("pair").isVisible(), false);
    await get("next").click();
    assert.equal(await ready(), first);
    await page.setViewportSize({ width: 375, height: 580 });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    assert.deepEqual(problems, []);
    console.log(engine.name(), "PASS offline review filters, 71 flags, 1746 clips, paired scripts and mobile layout");
  } finally {
    await browser.close();
  }
}
