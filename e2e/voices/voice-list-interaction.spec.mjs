import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("voice-list-interaction", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(15000);
  try {
    await page.goto("http://localhost:1437/voices?fixture=desktop&manyVoices=1&library=mine&auditionMedia=1");
    await page.getByRole("button", { name: "表格视图", exact: true }).click();
    await page.getByRole("searchbox", { name: "搜索我的音色" }).waitFor();
    const inspector = page.locator('[data-slot="voice-inspector"]');
    // 勾选框是行内控件：只切换选择，不打开音色详情。
    await page.getByRole("checkbox", { name: "选择音色「海潮」" }).check();
    assert.equal(await inspector.count(), 0);
    // 行内快捷播放不打开右侧检查器，直接调用参考音频播放。
    await page.getByRole("button", { name: "播放音色「海潮」的原始录音" }).click();
    await page.waitForFunction(() => window.fixture.calls.some((call) => call.command === "voice_reference_audio"));
    assert.equal(await inspector.count(), 0);
    // 整行可点：点非按钮单元格打开右侧检查器，且保持列表可切换。
    const firstRow = page.locator("tbody tr").first();
    const firstName = (await firstRow.locator("button").first().innerText()).split("\n")[0].trim();
    await firstRow.locator("td").nth(2).click();
    await inspector.waitFor();
    assert.equal(await inspector.getAttribute("aria-label"), firstName);
    // 检查器打开时直接点另一行可原地切换，无需先关闭。
    const secondRow = page.locator("tbody tr").nth(1);
    const secondName = (await secondRow.locator("button").first().innerText()).split("\n")[0].trim();
    await secondRow.locator("td").nth(2).click();
    await page.waitForFunction(
      (expected) => document.querySelector('[data-slot="voice-inspector"]')?.getAttribute("aria-label") === expected,
      secondName,
    );
    await page.keyboard.press("Escape");
    await inspector.waitFor({ state: "hidden" });
    // 行外区域（搜索框、批量操作）不触发右侧检查器。
    await page.getByRole("searchbox", { name: "搜索我的音色" }).click();
    await page.getByRole("button", { name: "全选搜索结果" }).click();
    assert.equal(await inspector.count(), 0);
    assert.equal(await page.locator('[data-slot="dialog-content"]').count(), 0);
    console.log("PASS row click opens non-modal inspector, supports direct switching and inline quick-play");
  } finally { await browser.close(); }
});
