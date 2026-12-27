import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "@playwright/test";

function fixture(index) {
  const buffer = Buffer.alloc(8044);
  buffer.write("RIFF");
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(16000, 24);
  buffer.writeUInt32LE(32000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  buffer.writeInt16LE(index, 44);
  return {name: "private-sample-" + index + ".wav", mimeType:"audio/wav", buffer};
}

test("local blind listening hides file names, requires playback and exports only judgments", async () => {
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXECUTABLE });
  try {
    const page = await browser.newPage({viewport: {width: 480, height: 750}});
    await page.context().setOffline(true);
    const outbound = [];
    page.on("request", req => { if (/^https?:/.test(req.url())) outbound.push(req.url()); });
    await page.goto(new URL("./emotion-review.html", import.meta.url).href);
    for (const accepted of [false, true]) {
      await page.locator("#tone").selectOption("生气");
      for (const i of [0,1,2]) await page.locator("input").nth(i).setInputFiles(fixture(i));
      await page.locator("#setup button").click();
      assert.doesNotMatch(await page.locator("body").innerText(), /private-sample|默认版|情绪版/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.equal(await page.locator("#review button").isDisabled(), true);
      for (const player of await page.locator("audio").all()) {
        await player.evaluate(audio => new Promise((resolve,reject) => {
          audio.addEventListener("ended", () => resolve(), {once:true});
          audio.play().catch(reject);
        }));
      }
      assert.equal(await page.locator("#review button").isEnabled(), true);
      for (const section of await page.locator("#pair section").all()) {
        await section.locator("select").nth(0).selectOption(accepted ? "是" : "不确定");
        await section.locator("select").nth(1).selectOption("是");
        await section.locator("select").nth(2).selectOption("无");
      }
      await page.locator("#preference").selectOption("听感相当");
      await page.locator("#review button").click();
      const pending = page.waitForEvent("download");
      await page.locator("#download").click();
      const download = await pending;
      let raw = "";
      for await (const chunk of await download.createReadStream()) raw += chunk.toString();
      assert.doesNotMatch(raw, /private-sample|blob:|wav|audio/);
      const report = JSON.parse(raw);
      assert.equal(report.suitable, accepted);
      assert.equal(report.tone, "生气");
      assert.deepEqual(report.ratings.map(row => row.version).sort(), ["默认版","情绪版"].sort());
      await page.locator("#reset").click();
      await page.locator("#setup").waitFor();
    }
    assert.deepEqual(outbound, []);
  } finally {
    await browser.close();
  }
});
