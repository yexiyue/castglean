import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("reading-toolbar", async ({ flowBrowser: browser }) => {
const errors = [];
try {
  for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) for (const width of [1440, 1024]) {
    const page = await browser.newPage({ viewport: { width, height: 780 } });
    page.setDefaultTimeout(15000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(`http://localhost:1437/project/fixture-project?fixture=desktop&largeDirectory=1&grouped=1&locale=${locale}&theme=${theme}`);
    const zh = locale === "zh";
    const main = page.getByRole("main", { name: zh ? "章节工作台" : "Chapter workspace" });
    await main.waitFor();
    const directory = page.getByRole("button", { name: zh ? "目录" : "Directory", exact: true });
    if (await directory.getAttribute("aria-expanded") === "false")
      await directory.click();
    const searchTrigger = page.getByRole("button", { name: zh ? "全局搜索" : "Global search", exact: true });
    const search = page.getByRole("combobox", { name: zh ? "全局搜索" : "Global search" });
    const reads = () => page.evaluate(() => window.fixture.calls.filter(call => call.command === "local_project_text").length);
    await page.locator('[data-slot="source-scroll"][aria-busy="false"]').waitFor();
    const before = await reads();
    await searchTrigger.click();
    await search.fill("2200");
    await page.getByRole("option").first().waitFor();
    assert.equal(await reads(), before, "filtering does not read source");
    await search.press("Enter");
    await page.waitForFunction(() => window.fixture.calls.some(call => call.command === "local_project_text" && call.args.line >= 21988));
    await searchTrigger.click();
    await search.fill("not-a-chapter");
    await page.getByText(zh ? "没有匹配结果" : "No matching results", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await search.waitFor({ state: "hidden" });
    const title = page.getByTitle(zh ? "章节更多操作" : "More chapter actions", { exact: true });
    await title.focus(); await title.press("Enter");
    const panel = page.getByRole("menu");
    await panel.waitFor();
    assert.match(await panel.innerText(), /\.txt/);
    await page.keyboard.press("Escape");
    await panel.waitFor({ state: "hidden" });
    assert.equal(await title.evaluate(el => el === document.activeElement), true);
    const display = page.getByRole("button", { name: zh ? "正文显示" : "Manuscript display", exact: true });
    const compact = page.getByRole("menuitemcheckbox", { name: zh ? "紧凑显示" : "Compact spacing", exact: true });
    await display.press("Enter");
    await compact.waitFor();
    assert.equal(await compact.getAttribute("aria-checked"), "true");
    await compact.press("Space");
    assert.equal(await compact.getAttribute("aria-checked"), "false");
    await page.keyboard.press("Escape");
    await compact.waitFor({ state: "hidden" });
    assert.equal(await display.evaluate(el => el === document.activeElement), true);
    await title.click();
    const go = page.getByRole("menuitem", { name: zh ? "转到行" : "Go to line", exact: true });
    await go.click();
    const dialog = page.getByRole("dialog", { name: zh ? "转到行" : "Go to line" });
    const line = dialog.getByRole("spinbutton", { name: zh ? "原文行号" : "Source line number" });
    await line.fill("0"); await line.press("Enter");
    await dialog.getByText(zh ? "请输入有效行号。" : "Enter a valid line number.").waitFor();
    await line.fill("12"); await line.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await page.waitForFunction(() => window.fixture.calls.some(call => call.command === "local_project_text" && call.args.line === 11));
    await page.keyboard.press(process.platform === "darwin" ? "Meta+g" : "Control+g");
    await dialog.waitFor();
    assert.equal(await line.inputValue(), "12");
    assert.equal(await line.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await title.click();
    await page.getByRole("menuitem", { name: zh ? "分卷设置" : "Volume settings", exact: true }).click();
    const volume = page.getByRole("dialog", { name: zh ? "分卷设置" : "Volume settings" });
    await volume.waitFor(); await page.keyboard.press("Escape"); await volume.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS actual reading toolbar, directory search, focus and explicit navigation across 8 locale/theme/width combinations");
} finally { await browser.close(); }
});
