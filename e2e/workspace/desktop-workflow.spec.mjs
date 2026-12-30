import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("desktop-workflow", async ({ flowBrowser: browser }) => {
const errors = [];
async function open(path, width = 1024) {
 const page = await browser.newPage({ viewport: { width, height: 680 } });
 page.setDefaultTimeout(10000);
 page.on("pageerror", e => errors.push(e.message));
 await page.goto(`http://localhost:1437${path}${path.includes("?") ? "&" : "?"}fixture=desktop`);
 await page.locator("main").first().waitFor();
 return page;
}
async function close(page) {
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
}
const calls = (page, command) => page.evaluate(command => window.fixture.calls.filter(c => c.command === command).length, command);
try {
 for (const fail of [false, true]) {
  const page = await open("/?empty=1&onboardingCompleted=1");
  await page.evaluate(fail => { window.fixture.failSelect = fail; }, fail);
  const choose = page.getByRole("button", { name: "选择 TXT 文件", exact: true });
  const shelfImport = page.getByRole("button", { name: "导入小说", exact: true });
  const submit = page.getByRole("button", { name: "导入 1 个文件", exact: true });
  // 入口只进入导入页：不直接打开文件选择器，也不产生工程。
  await shelfImport.click();
  await page.waitForURL("**/import**");
  await choose.waitFor();
  assert.equal(await calls(page, "local_source_select"), 0);
  assert.equal(await page.getByRole("dialog").count(), 0);
  assert.equal(await calls(page, "local_project_create"), 0);
  assert.equal(await calls(page, "local_project_import"), 0);
  await choose.click();
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "local_source_select"));
  if (fail) await page.getByRole("alert").waitFor();
  else assert.equal(new URL(page.url()).pathname, "/import");
  await page.evaluate(() => { window.fixture.failSelect = false; window.fixture.selectedFiles = [{ id:"selected", filename:"公开样本.txt", encoding:"gbk", bytes:100, samples:["第一章\uFFFD"] }]; });
  await choose.click();
  await page.getByText("公开样本.txt", { exact: true }).waitFor();
  await submit.waitFor();
  assert.equal(await page.getByRole("textbox", { name: "书名", exact: true }).inputValue(), "公开样本");
  await page.getByRole("textbox", { name: "书名", exact: true }).fill(" ");
  await submit.click();
  await page.getByText("请输入书名。", { exact: true }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "书名", exact: true }).evaluate(el => el === document.activeElement), true);
  await page.getByRole("textbox", { name: "书名", exact: true }).fill("公开样本");
  assert.equal(await calls(page, "local_project_create"), 0);
  assert.equal(await calls(page, "local_project_import"), 0);
  await page.getByRole("button", { name: "移除 公开样本.txt", exact: true }).click();
  assert.equal(await calls(page, "local_source_release"), 1);
  assert.equal(await calls(page, "local_project_import"), 0);
  await close(page);
 }
 console.log("PASS cancel/error/retry without premature project creation, encoding preview and handle release");
 let page = await open("/models");
 const row = page.getByRole("button", { name: "Kokoro", exact: true });
 await row.focus(); await row.press("Enter");
 await page.getByRole("dialog").waitFor();
 await page.keyboard.press("Escape");
 await page.getByRole("dialog").waitFor({ state: "hidden" });
 assert.equal(await row.evaluate(el => el === document.activeElement), true);
 assert.equal(await calls(page, "prepare_model"), 0);
 const header = page.locator('[data-slot="page-heading"]');
 assert.ok(await header.evaluate(el => el.getBoundingClientRect().height) <= 56);
 assert.equal(await header.getByRole("tab", { name: "语音合成", exact: true }).count(), 1);
 await close(page);
 page = await open("/voices?library=library");
 assert.equal(await page.getByRole("button", { name: "导出所选音色", exact: true }).count(), 0);
 await page.getByRole("button", { name: "选择", exact: true }).click();
 await page.getByRole("button", { name: "全选", exact: true }).click();
 await page.getByRole("button", { name: "导出所选音色", exact: true }).waitFor();
 await page.getByRole("button", { name: "取消全选", exact: true }).click();
 assert.equal(await page.getByRole("button", { name: "导出所选音色", exact: true }).count(), 0);
 await page.getByRole("button", { name: "完成", exact: true }).click();
 const openDesign = page.getByRole("link", { name: "文字设计", exact: true });
 await openDesign.click();
 await page.waitForURL(url => url.pathname === "/voices/design" && url.searchParams.get("library") === "library");
 await page.getByRole("combobox", { name: "设计引擎", exact: true }).waitFor();
 assert.equal(await page.getByRole("region", { name: "音色设计引擎", exact: true }).count(), 0);
 await page.getByRole("textbox", { name: "音色名称", exact: true }).fill("创作草稿");
 await page.locator('[data-slot="page-heading"]').getByRole("link", { name: "音色中心", exact: true }).click();
 await page.getByRole("tab", { name: "音色库", exact: true, selected: true }).waitFor();
 await openDesign.click();
 assert.equal(await page.getByRole("textbox", { name: "音色名称", exact: true }).inputValue(), "创作草稿");
 await close(page);
 page = await open("/voices/design?unready=1");
 await page.getByRole("region", { name: "音色设计引擎", exact: true }).waitFor();
 assert.equal(await page.getByRole("button", { name: "生成音色候选", exact: true }).isDisabled(), true);
 await page.getByRole("button", { name: /Qwen Voice Design/ }).click();
 await page.getByRole("button", { name: "准备模型", exact: true }).waitFor();
 assert.equal(await calls(page, "start_voice_job"), 0);
 await close(page);
 assert.deepEqual(errors, []);
 console.log("PASS compact context bar, full-row keyboard/focus, contextual export, ready/unready resource access and creation draft");
} finally { await browser.close(); }
});
