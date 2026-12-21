import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("voice-delete-focus", async ({ flowBrowser: browser }) => {
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  await page.goto("http://localhost:1437/voices?fixture=desktop&manyVoices=1&library=library&voiceLibraryDeletion=1");
  const search = page.getByRole("searchbox", { name: "搜索音色库" });
  const first = page.getByRole("button", { name: "查看音色「山风」" });
  await first.click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(el => document.activeElement === el, await first.elementHandle());
  for (const name of ["山风", "海潮"]) {
    await page.getByRole("button", { name: `查看音色「${name}」` }).click();
    const inspector = page.locator('[data-slot="voice-inspector"]');
    await inspector.getByRole("button", { name: `音色「${name}」的更多操作` }).click();
    await page.getByRole("menuitem", { name: "删除音色" }).click();
    // 音色与详情一起从列表消失，删除结果由顶部提示回执。
    await page.getByRole("region", { name: "通知" }).getByText(`已删除音色「${name}」`).waitFor();
    await page.waitForFunction(el => document.activeElement === el, await search.elementHandle());
    assert.equal(await page.getByRole("button", { name: `查看音色「${name}」` }).count(), 0);
  }
  assert.equal(await page.getByRole("button", { name: "查看音色「山雨」" }).count(), 1);
  console.log("PASS ordinary close restores row focus and deleting a voice restores search focus");
} finally { await browser.close(); }
});
