import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("whitespace-route", async ({ flowBrowser: browser }) => {
const errors = [];
const reader = page => page.locator('[data-slot="source-scroll"]');
const row = (page, line) => page.locator(`[data-source-row="${line}"]`);
const end = (page) => reader(page).locator('[data-slot="chapter-reading-end"]');
const lineActions = (page) => page.locator('[data-source-actions="line"]');
const settle = page => page.waitForFunction(() => document.querySelector('[data-slot="source-scroll"]')?.getAttribute("aria-busy") === "false");
const copy = page => reader(page).evaluate(el => { const data = new DataTransfer(); el.dispatchEvent(new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data })); return data.getData("text/plain"); });
async function openSpacingOption(page, locale = "zh") {
 const zh = locale === "zh";
 await page.getByRole("button", { name: zh ? "正文显示" : "Manuscript display", exact: true }).click();
 const option = page.getByRole("menuitemcheckbox", { name: zh ? "紧凑显示" : "Compact spacing", exact: true });
 await option.waitFor();
 return option;
}
async function setCompact(page, compact, locale) {
 const option = await openSpacingOption(page, locale);
 assert.equal(await option.getAttribute("aria-checked"), String(!compact));
 await option.click();
 assert.equal(await option.getAttribute("aria-checked"), String(compact));
 await page.keyboard.press("Escape");
 await option.waitFor({ state: "hidden" });
}
async function jump(page, line) {
 await page.getByTitle("章节更多操作", { exact: true }).click(); await page.getByRole("menuitem", { name: "转到行", exact: true }).click();
 const dialog = page.getByRole("dialog", { name: "转到行" });
 const field = dialog.getByRole("spinbutton", { name: "原文行号" });
 await field.fill(String(line + 1)); await field.press("Enter");
 await dialog.waitFor({ state: "hidden" }); await page.locator(`[data-source-line="${line}"]`).waitFor({ state: "attached" }); await settle(page);
}
async function open(query = "", width = 1440) {
 const page = await browser.newPage({ viewport: { width, height: 780 } });
 page.setDefaultTimeout(15000); page.on("pageerror", error => errors.push(error.message));
 await page.goto(`http://localhost:1437/project/fixture-project?fixture=desktop&richWhitespace=1${query}`);
 await page.locator('[data-source-line="0"]').waitFor(); await settle(page); return page;
}
try {
 let page = await open();
 await row(page, 26).scrollIntoViewIfNeeded();
 await row(page, 66).waitFor({ state: "attached" });
 assert.equal(await row(page, 4).evaluate(el => el.getBoundingClientRect().height), 0);
 const blankGap = await reader(page).evaluate(el =>
   el.querySelector('[data-source-row="66"]').getBoundingClientRect().top -
   el.querySelector('[data-source-row="26"]').getBoundingClientRect().bottom
 );
 assert.equal(blankGap, 0);
 await page.getByRole("button", { name: "正文显示", exact: true }).click();
 await page.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
 assert.equal(await row(page, 26).locator('[data-slot="source-line-number"]').textContent(), "27");
 assert.equal(await row(page, 66).locator('[data-slot="source-line-number"]').textContent(), "67");
 assert.equal(await row(page, 27).getByRole("button").count(), 0);
 await page.getByRole("menuitemcheckbox", { name: "显示行号", exact: true }).click();
 await page.keyboard.press("Escape");
 const expected = await page.evaluate(() => window.fixture.sourceRows.source.slice(26, 67).map(row => row.text).join(""));
 await page.evaluate(() => { const a = document.querySelector('[data-source-line="26"]'), b = document.querySelector('[data-source-line="66"]'); getSelection().setBaseAndExtent(b.firstChild, b.firstChild.length, a.firstChild, 0); });
 await page.getByRole("button", { name: "引用选中的原文", exact: true }).waitFor();
 assert.equal(await copy(page), expected);
 await setCompact(page, false); await settle(page);
 assert.equal(await copy(page), expected);
 assert.equal(await page.evaluate(() => getSelection().anchorNode.parentElement.closest('[data-source-line]').dataset.sourceLine), "66");
 assert.equal(await row(page, 30).evaluate(el => el.getBoundingClientRect().height), 36);
 await page.evaluate(() => {
   const blank = document.querySelector('[data-source-row="30"]');
   blank.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
   blank.dispatchEvent(new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }));
 });
 assert.equal(await lineActions(page).count(), 0);
 assert.equal(await row(page, 30).getAttribute("tabindex"), null);
 await setCompact(page, true); await settle(page);
 assert.equal(await copy(page), expected);
 await page.getByRole("button", { name: "引用选中的原文", exact: true }).click();
 await page.getByRole("textbox", { name: "工程问题或补充说明" }).fill("检查原文空白");
 await page.getByRole("button", { name: "发送", exact: true }).click();
 await page.waitForFunction(() => window.fixture.calls.some(c => c.command === "agent_start"));
 const prompt = await page.evaluate(() => window.fixture.calls.find(c => c.command === "agent_start").args.request.input.messages.at(-1).content);
 assert.ok(prompt.includes(expected));
 assert.equal(prompt.includes("空行 ×"), false);
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 page = await open();
 assert.ok((await page.locator('[data-source-line="3"]').textContent()).startsWith("　　段首中文🌲"));
 await jump(page, 68);
 await page.evaluate(() => { const a = document.querySelector('[data-source-line="68"]'), b = document.querySelector('[data-source-line="71"]'); getSelection().setBaseAndExtent(a.firstChild, 0, b.firstChild, b.firstChild.length); });
 assert.equal(await copy(page), await page.evaluate(() => window.fixture.sourceRows.source.slice(68, 72).map(row => row.text).join("")));
 await page.evaluate(() => getSelection().removeAllRanges()); await jump(page, 40);
 assert.equal(await row(page, 40).evaluate(el => el.getBoundingClientRect().height), 0);
 assert.equal(await lineActions(page).count(), 0);
 const anchor = () => page.locator('[data-source-row="40"]').evaluate(el => el.getBoundingClientRect().top);
 const top = await anchor();
 await setCompact(page, false); await settle(page);
 assert.ok(Math.abs(await anchor() - top) < 4);
 await setCompact(page, true); await settle(page);
 assert.ok(Math.abs(await anchor() - top) < 4);
 await page.getByTitle("章节更多操作", { exact: true }).click(); await page.getByRole("menuitem", { name: "分卷设置", exact: true }).click();
 assert.match(await page.getByRole("dialog").innerText(), /第 41 行/);
 await page.keyboard.press("Escape"); await page.getByRole("dialog").waitFor({ state: "hidden" });
 assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "local_project_edit")), false);
 await setCompact(page, false);
 await page.getByRole("treeitem", { name: /第二章 原样查看/ }).click();
 await page.getByRole("heading", { name: "第二章 原样查看", exact: true }).waitFor();
 const chapterSpacing = await openSpacingOption(page);
 assert.equal(await chapterSpacing.getAttribute("aria-checked"), "false");
 await page.keyboard.press("Escape");
 await chapterSpacing.waitFor({ state: "hidden" });
 await page.getByRole("treeitem", { name: /空白章节/ }).click();
 await page.getByRole("heading", { name: "空白章节", exact: true }).waitFor();
 await settle(page);
 assert.ok(await page.locator('[data-source-line]').count() < 160, "original mode bounds the all-blank source DOM");
 await setCompact(page, true); await settle(page);
 await end(page).waitFor({ state: "attached" });
 assert.equal(await reader(page).getByRole("button").count(), 0);
 assert.ok(await page.locator('[data-source-line]').count() <= 60);
 assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "local_project_edit")), false);
 await page.close();
 page = await open("&longblank=1");
 await row(page, 26).scrollIntoViewIfNeeded();
 await row(page, 500).waitFor({ state: "attached" });
 assert.ok(await page.locator('[data-source-line]').count() < 160);
 const expectedLong = await page.evaluate(() => window.fixture.sourceRows.source.slice(26, 501).map(row => row.text).join(""));
 const before = await page.evaluate(() => window.fixture.calls.filter(c => c.command === "local_project_text").length);
 const immediate = await page.evaluate(() => { const a = document.querySelector('[data-source-line="26"]'), b = document.querySelector('[data-source-line="500"]'); getSelection().setBaseAndExtent(a.firstChild, 0, b.firstChild, b.firstChild.length); const data = new DataTransfer(); const event = new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData: data }); document.querySelector('[data-slot="source-scroll"]').dispatchEvent(event); return { prevented: event.defaultPrevented, text: data.getData("text/plain") }; });
 assert.deepEqual(immediate, { prevented: true, text: "" });
 await page.getByRole("button", { name: "引用选中的原文", exact: true }).waitFor();
 assert.equal(await copy(page), expectedLong);
 assert.ok(await page.evaluate(n => window.fixture.calls.filter(c => c.command === "local_project_text").length > n, before));
 await page.evaluate(() => getSelection().removeAllRanges()); await settle(page);
 await page.waitForFunction(() => document.querySelectorAll('[data-source-line]').length < 160);
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 page = await open();
 await setCompact(page, false); await settle(page);
 await page.evaluate(() => { const a = document.querySelector('[data-source-line="3"]'); getSelection().setBaseAndExtent(a.firstChild, 0, a.firstChild, 4); });
 await reader(page).focus(); await page.keyboard.press("Shift+ArrowRight");
 assert.equal(await copy(page), await page.evaluate(() => window.fixture.sourceRows.source[3].text.slice(0, 5)));
 await page.evaluate(() => getSelection().removeAllRanges());
 const originalBlank = row(page, 28);
 await originalBlank.hover();
 assert.equal(await originalBlank.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0)");
 await originalBlank.click({ button: "right" });
 assert.equal(await lineActions(page).count(), 0);
 await page.evaluate(() => { const a = document.querySelector('[data-source-line="28"]'); getSelection().setBaseAndExtent(a.firstChild, 0, a.firstChild, a.firstChild.length); });
 await page.waitForFunction(() => !document.querySelector('[data-source-actions="selection"]'));
 assert.equal(await copy(page), await page.evaluate(() => window.fixture.sourceRows.source[28].text));
 await page.close();
 page = await open();
 await page.evaluate(() => { window.fixture.delayTextFrom = 85; });
 await page.getByRole("treeitem", { name: /第二章 原样查看/ }).click();
 await page.waitForFunction(() => typeof window.fixture.releaseText === "function");
 await page.getByRole("treeitem", { name: /空白章节/ }).click();
 await page.getByRole("heading", { name: "空白章节", exact: true }).waitFor();
 await end(page).waitFor({ state: "attached" });
 await page.evaluate(() => window.fixture.releaseText()); await settle(page);
 assert.equal(await reader(page).getByRole("button").count(), 0);
 assert.equal(await page.locator('[data-source-line="90"]').count(), 0, "late first-source read cannot enter the second source");
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 await page.close();
 for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) {
  page = await open(`&locale=${locale}&theme=${theme}`, 1024);
  await row(page, 26).scrollIntoViewIfNeeded();
 await row(page, 66).waitFor({ state: "attached" });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await setCompact(page, false, locale); await settle(page);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "local_project_edit")), false);
  await page.close();
 }
 page = await browser.newPage({ viewport: { width: 1440, height: 780 } });
 page.on("pageerror", error => errors.push(error.message));
 await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&whitespace=1");
 await row(page, 3).waitFor({ state: "attached" });
 assert.equal(await row(page, 3).evaluate(el => el.getBoundingClientRect().height), 0);
 await setCompact(page, false); await settle(page);
 assert.equal(await page.locator('[data-source-line="4"]').textContent(), "　\t \r\n");
 assert.ok(await page.locator('[data-source-row="4"]').evaluate(el => el.getBoundingClientRect().height) > 0);
 await page.getByRole("link", { name: "工程首页", exact: true }).click();
 await page.getByRole("main", { name: "工程", exact: true }).waitFor(); await page.goBack();
 await row(page, 4).waitFor({ state: "visible" });
 await setCompact(page, true); await row(page, 3).waitFor({ state: "attached" });
 assert.deepEqual(await page.evaluate(() => window.fixture.unexpected), []);
 assert.equal(await page.evaluate(() => window.fixture.calls.some(c => c.command === "local_project_edit")), false);
 await page.close();
 assert.deepEqual(errors, []);
 console.log("PASS actual route: inert blank rows, exact backward selection and virtual whitespace rehydration");
} finally { await browser.close(); }
});
