import assert from "node:assert/strict";
import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

test("directory distinguishes pointer selection from keyboard focus", async ({ flowBrowser }) => {
  for (const { width, locale, theme } of [
    { width: 1440, locale: "zh", theme: "light" },
    { width: 1024, locale: "en", theme: "dark" },
  ]) {
    const page = await flowBrowser.newPage({ viewport: { width, height: 780 } });
    await page.goto(`/project/fixture-project?fixture=desktop&largeDirectory=1&locale=${locale}&theme=${theme}`);
    const tree = page.getByRole("tree");
    const selected = tree.getByRole("treeitem").nth(1);
    const next = tree.getByRole("treeitem").nth(2);
    await expect(selected).toHaveText("第 2 章 山海之间的来客与归途");
    await selected.click();
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(tree).toBeFocused();
    await expect(tree).toHaveCSS("box-shadow", "none");
    await expect(selected).toHaveCSS("box-shadow", "none");

    await page.keyboard.press("ArrowDown");
    const nextId = await next.getAttribute("id");
    await expect(tree).toHaveAttribute("aria-activedescendant", nextId);
    await expect(next).toHaveAttribute("aria-selected", "false");
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(next).not.toHaveCSS("box-shadow", "none");
    await page.keyboard.press("Enter");
    await expect(next).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("Shift+Tab");
    await expect(tree).not.toBeFocused();
    await page.keyboard.press("Tab");
    await expect(tree).toBeFocused();
    await expect(next).not.toHaveCSS("box-shadow", "none");

    await selected.click();
    await expect(selected).toHaveAttribute("aria-selected", "true");
    await expect(tree).toBeFocused();
    await expect(tree).toHaveCSS("box-shadow", "none");
    await expect(selected).toHaveCSS("box-shadow", "none");
    await page.close();
  }
});

test("directory-inspectors", async ({ flowBrowser: browser }) => {
const errors = [];
async function open(path, width = 1440) {
 const page = await browser.newPage({ viewport: { width, height: 780 } });
 page.setDefaultTimeout(30000); page.on("pageerror", e => errors.push(e.message));
 await page.goto(`http://localhost:1437${path}`, { timeout: 60000 });
 await page.locator("main").first().waitFor();
 return page;
}
const top = locator => locator.evaluate(el => el.getBoundingClientRect().top);
try {
 let page;
 for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
  page = await open(`/?fixture=desktop&empty=1&onboardingCompleted=1&locale=${locale}&theme=${theme}`, 1024);
  const trigger = page.getByRole("button", { name: locale === "zh" ? "导入小说" : "Import novel", exact: true });
  await page.evaluate(() => { window.fixture.selectedFiles = [{ id: "selected-source", filename: "公开样本.txt", encoding: "gbk", bytes: 100, samples: ["第一章\uFFFD"] }]; });
  await trigger.click();
  await page.waitForURL("**/import**");
  await page.getByRole("button", { name: locale === "zh" ? "选择 TXT 文件" : "Choose TXT files", exact: true }).click();
  const title = page.getByRole("textbox", { name: locale === "zh" ? "书名" : "Book title", exact: true });
  await title.fill("Shared draft");
  assert.equal(await title.inputValue(), "Shared draft");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByRole("button", { name: locale === "zh" ? "移除 公开样本.txt" : "Remove 公开样本.txt", exact: true }).click();
  assert.equal(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "local_source_release").length), 1);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "local_project_create")), false);
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
 }
 page = await open("/voices/new?fixture=desktop", 1024);
 const advanced = page.getByRole("button", { name: "高级选项", exact: true });
 await advanced.waitFor();
 const generate = page.getByRole("button", { name: "生成音色候选", exact: true, includeHidden: true });
 const generateTop = await top(generate);
 await advanced.click();
 await page.getByRole("textbox", { name: "随机种子（可选）", exact: true }).fill("42");
 assert.equal(await top(generate), generateTop);
 await page.keyboard.press("Escape");
 await page.getByRole("dialog").waitFor({ state: "hidden" });
 await advanced.click(); assert.equal(await page.getByRole("textbox", { name: "随机种子（可选）", exact: true }).inputValue(), "42");
 await page.keyboard.press("Escape");
 await page.getByRole("dialog").waitFor({ state: "hidden" });
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();

 page = await open("/voices?fixture=desktop&library=library&inspectors=1", 1024);
 const results = page.getByRole("button", { name: "查看每个音色的结果", exact: true });
 await results.click();
 await page.getByRole("dialog", { name: "查看每个音色的结果", exact: true }).getByText("山风", { exact: false }).waitFor();
 await page.getByRole("dialog", { name: "查看每个音色的结果", exact: true }).getByText("来源文件：公开样本.voice", { exact: true }).waitFor();
 await page.keyboard.press("Escape");
 await page.getByRole("dialog").waitFor({ state: "hidden" });
 await page.getByRole("button", { name: "查看导入预览", exact: true }).click();
 const parent = page.getByRole("dialog", { name: "导入音色包", exact: true });
 await parent.waitFor();
 const reference = parent.getByRole("button", { name: "查看参考信息", exact: true });
 await reference.click();
 const child = page.getByRole("dialog", { name: "查看参考信息", exact: true });
 await child.getByText("包内参考文本：山风穿过松林。", { exact: true }).waitFor();
 await page.keyboard.press("Escape");
 await child.waitFor({ state: "hidden" });
 assert.equal(await parent.isVisible(), true);
 assert.equal(await reference.evaluate(el => el === document.activeElement), true);
 await page.keyboard.press("Escape");
 await parent.waitFor({ state: "hidden" });
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 page = await open("/voices?fixture=desktop&library=library", 1024);
 await page.getByRole("button", { name: "查看音色「山风」", exact: true }).click();
 const inspector = page.locator('[data-slot="voice-inspector"]');
 const menuButton = inspector.getByRole("button", { name: "音色「山风」的更多操作", exact: true });
 await menuButton.waitFor();
 await menuButton.click();
 const menuItem = page.getByRole("menuitem", { name: "重命名" });
 await menuItem.waitFor();
 await page.keyboard.press("Escape");
 await menuItem.waitFor({ state: "hidden" });
 assert.equal(await inspector.isVisible(), true);
 assert.equal(await menuButton.evaluate(el => el === document.activeElement), true);
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 console.log("PASS actual voice transfer results, nested import references and management: Escape closes only top inspector and restores focus");

 for (const [width, theme] of [[1440, "light"], [1024, "dark"]]) {
  page = await open(`/project/fixture-project?fixture=desktop&largeDirectory=1&grouped=1&theme=${theme}`, width);
  const tree = page.getByRole("tree", { name: "章节树", exact: true });
  const directory = page.getByRole("button", { name: "目录", exact: true });
  if (await directory.getAttribute("aria-expanded") === "false")
    await directory.click();
  await tree.waitFor();
  await page.screenshot({ path: `src-tauri/target/workbench-acceptance/directory-route-${width}-${theme}.png`, animations: "disabled" });
  await tree.focus(); await tree.press("End"); await tree.press("Enter");
  await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "local_project_text" && c.args.line === 23340));
  await page.getByRole("button", { name: "待检查", exact: true }).click();
  await page.locator('[data-slot="chapter-issues-scroll"]').getByRole("button").first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
  await page.close();
 }
 console.log("PASS actual splitting route: grouped 2335 chapters, fixed issues, keyboard End, wide/light and narrow/dark without overflow");

 page = await open("/voices/new?fixture=desktop&inspectors=1", 1024);
 const candidate = page.getByRole("article", { includeHidden: true }).filter({ hasText: "山风候选" });
 const openAudition = candidate.getByRole("button", { name: "打开试听配置", exact: true });
 const closeAudition = candidate.getByRole("button", { name: "收起试听配置", exact: true });
 await openAudition.waitFor();
 await openAudition.click();
 const auditionPanel = candidate.getByRole("region", { name: "试听配置", exact: true });
 await auditionPanel.waitFor();
 await auditionPanel.getByRole("textbox", { name: "试听文本", exact: true }).fill("保留候选试听草稿");
 assert.equal(await page.getByRole("dialog").count(), 0);
 await closeAudition.click();
 await auditionPanel.waitFor({ state: "hidden" });
 assert.equal(await openAudition.evaluate(el => el === document.activeElement), true);
 await openAudition.click();
 assert.equal(await auditionPanel.getByRole("textbox", { name: "试听文本", exact: true }).inputValue(), "保留候选试听草稿");
 await closeAudition.click();
 await auditionPanel.waitFor({ state: "hidden" });
 assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "start_voice_job")), false);
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 console.log("PASS candidate audition inline panel retains draft and focus without starting jobs");
 assert.deepEqual(errors, []);
 console.log("PASS actual import route in 4 locale/theme layouts and voice advanced settings: no background shift, retained input, Escape/focus, no unintended save");
} finally { await browser.close(); }
});
