import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("reference-recovery", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
page.setDefaultTimeout(20000);
try {
  await page.goto("http://localhost:1437/voices/new?fixture=desktop&referenceRecovery=1");
  await page.getByRole("tab", { name: "音色克隆" }).click();
  await page.getByLabel("音色名称").fill("公开录音");
  await page.getByRole("button", { name: "先填写文字" }).click();
  await page.getByLabel("声音描述").fill("温和沉稳的女声");
  await page.getByLabel("准确转写").fill("公开参考文本");
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.evaluate(() => { window.fixture.loseReferenceReply = true; });
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await page.getByRole("button", { name: "继续试听与保存" }).click();
  await page.getByText("创建结果尚未确认；重试保留原请求，停止恢复前请检查候选列表。").waitFor();
  await page.locator('[data-slot="page-heading"]').getByRole("link", { name: "音色中心" }).click();
  await page.getByRole("button", { name: "重试「公开录音」的录音候选创建" }).click();
  await page.getByText("参考录音：公开录音").waitFor({ state: "hidden" });
  const calls = await page.evaluate(() => window.fixture.calls.filter(call => call.command === "create_voice_reference_candidate"));
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].args, calls[1].args);
  assert.equal(await page.evaluate(() => window.fixture.referenceSelections), 2);
  await page.getByRole("link", { name: "创建音色", exact: true }).click();
  await page.getByRole("tab", { name: "音色克隆" }).click();
  assert.equal(await page.getByLabel("准确转写").inputValue(), "公开参考文本");
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.getByRole("button",{name:"沿用上一段文字"}).click();
  await page.evaluate(() => { window.fixture.failStudioReadAfterReference = true; });
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await page.getByRole("button", { name: "继续试听与保存" }).click();
  await page.getByText("候选已创建，读取列表失败。").waitFor();
  await page.evaluate(() => { window.fixture.failStudioRead = false; window.fixture.failStudioReadAfterReference = false; });
  await page.getByRole("button", { name: "重新读取「公开录音」的录音候选" }).click();
  await page.getByText("参考录音：公开录音").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.fixture.referenceSelections), 4);
  await page.evaluate(() => { window.fixture.cancelReference = true; });
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.waitForFunction(() => window.fixture.referenceSelections === 5);
  assert.equal(await page.getByLabel("准确转写").inputValue(), "公开参考文本");
  console.log("PASS reference receipt replay, read-only recovery and cancellation");
} finally { await browser.close(); }
});
