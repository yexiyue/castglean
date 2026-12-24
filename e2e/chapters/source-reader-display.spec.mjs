import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chapterTask } from "../chapter-task.mjs";
import { test } from "../managed-browser.mjs";

for (const theme of ["light", "dark"]) {
  test(`manuscript display at 1024 px in ${theme} mode`, async ({ flowBrowser }) => {
    const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&speakerDisplay=1&theme=${theme}`);

    const reader = page.locator('[data-slot="source-scroll"]');
    const row = reader.locator('[data-source-row="1"]');
    const numbers = reader.locator('[data-slot="source-line-number"]');
    const display = page.getByRole("button", { name: "正文显示", exact: true });
    const option = (name) => page.getByRole("menuitemcheckbox", { name, exact: true });
    const first = row.locator("[data-segment-id]").first();
    const second = row.locator("[data-segment-id]").nth(1);
    const narration = reader.locator('[data-source-row="3"] [data-segment-id]');
    const outline = (segment) => segment.evaluate((element) => {
      const { boxShadow, outlineStyle } = getComputedStyle(element);
      return { boxShadow, outlineStyle };
    });
    const background = (segment) => segment.evaluate((element) => getComputedStyle(element).backgroundColor);
    const float = page.locator('[data-source-actions="segment"]');
    const lineFloat = page.locator('[data-source-actions="line"]');

    await row.waitFor();
    assert.equal(await numbers.count(), 0);
    await row.hover();
    assert.equal(await row.evaluate((element) => getComputedStyle(element).backgroundColor), await row.evaluate((element) => getComputedStyle(element).getPropertyValue("--accent").trim()));
    await display.click();
    assert.equal(await option("显示行号").getAttribute("aria-checked"), "false");
    assert.equal(await option("显示角色标记").getAttribute("aria-checked"), "true");
    assert.equal(await option("显示角色标记").getAttribute("aria-disabled"), "true");
    await page.keyboard.press("Escape");

    await (await chapterTask(page, "分析本章角色")).click();
    await first.waitFor();
    await second.waitFor();
    await display.click();
    assert.equal(await option("显示角色标记").getAttribute("aria-checked"), "true");
    await page.keyboard.press("Escape");
    await row.hover({ position: { x: 1, y: 1 } });
    assert.equal(await row.evaluate((element) => getComputedStyle(element).backgroundColor), await row.evaluate((element) => getComputedStyle(element).getPropertyValue("--accent").trim()));
    assert.equal(await row.locator('[data-slot="speaker-inline"]').count(), 0);
    assert.equal((await row.innerText()).includes("阿岚"), false);
    assert.equal((await row.innerText()).includes("小舟"), false);
    const inlineStart = (segment) => segment.evaluate((element) => ({
      prefix: element.previousSibling.textContent,
      prefixWidth: element.previousElementSibling.getBoundingClientRect().width,
      firstChar: element.textContent[0],
    }));
    for (const [segment, prefix] of [[first, "　　"], [second, " "]]) {
      const start = await inlineStart(segment);
      assert.equal(start.prefix, prefix, "source indentation stays outside the colored range");
      assert.equal(start.firstChar, "“");
    }
    const indentWithRoles = (await inlineStart(first)).prefixWidth;
    assert.ok(indentWithRoles > 12, "speaker marks keep the source paragraph indent intact");
    await display.click();
    await option("显示角色标记").click();
    await page.keyboard.press("Escape");
    assert.equal((await inlineStart(first)).prefixWidth, indentWithRoles, "toggling speaker marks does not shift paragraph layout");
    await display.click();
    await option("显示角色标记").click();
    await page.keyboard.press("Escape");
    const lineWidth = () => row.locator("[data-source-line]").evaluate((el) => el.getBoundingClientRect().width);
    const constrainedWidth = await lineWidth();
    await display.click();
    assert.equal(await option("缩减行宽").getAttribute("aria-checked"), "true");
    await option("缩减行宽").click();
    await page.keyboard.press("Escape");
    assert.ok((await lineWidth()) > constrainedWidth, "turning off readable line length expands manuscript width");
    await display.click();
    await option("缩减行宽").click();
    await page.keyboard.press("Escape");
    const copied = await row.evaluate(async (element) => {
      const { sourceSelection } = await import("/src/lib/projects/source-selection.ts");
      const leaf = element.querySelector("[data-source-line]");
      const range = document.createRange();
      range.selectNodeContents(leaf);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const text = sourceSelection(element.closest('[data-slot="source-scroll"]')).text;
      getSelection().removeAllRanges();
      return text;
    });
    assert.ok(copied.startsWith("　　“我们走吧。” “再等一下"));
    const firstBounds = await first.boundingBox();

    assert.ok(await second.evaluate((element) => element.getClientRects().length > 1), "the second role's background follows text wrapping");
    const firstRest = await background(first);
    const secondRest = await background(second);
    assert.notEqual(firstRest, secondRest, "different speakers have different default colors");
    await first.hover();
    assert.notEqual(await background(first), firstRest);
    assert.equal(await float.count(), 0, "hover does not wait for the toolbar");
    await float.getByText("阿岚", { exact: true }).waitFor();
    const dot = '[data-slot="speaker-color-dot"]';
    const speakerColor = await first.getAttribute("data-speaker-color");
    const colorToken = await first.evaluate((element) => getComputedStyle(element).getPropertyValue("--speaker-color").trim());
    assert.ok(speakerColor !== null && colorToken);
    assert.equal(await float.locator(dot).getAttribute("data-speaker-color"), speakerColor);
    assert.equal(await float.locator(dot).evaluate((element) => getComputedStyle(element).backgroundColor), colorToken);
    assert.equal(await reader.locator(dot).count(), 0);
    assert.equal(await first.getAttribute("aria-description"), "阿岚");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await reader.evaluate((element) => element.scrollWidth > element.clientWidth), false);
    await first.click();
    await first.and(row.locator('[data-selected="true"]')).waitFor();
    const firstSelected = await background(first);
    assert.notEqual(firstSelected, firstRest);
    await second.click();
    await second.and(row.locator('[data-selected="true"]')).waitFor();
    assert.notEqual(await background(second), secondRest);
    assert.notEqual(await background(second), firstSelected);
    assert.deepEqual(await outline(second), { boxShadow: "none", outlineStyle: "none" }, "pointer selection has no border on a wrapped fragment");
    await page.mouse.move(8, 5);
    await float.waitFor({ state: "hidden" });
    await mkdir("src-tauri/target/source-reader-display", { recursive: true });
    await page.screenshot({ path: `src-tauri/target/source-reader-display/${theme}-speaker-colors.png`, animations: "disabled" });
    await narration.hover();
    const neutralHover = await background(narration);
    await narration.click();
    await narration.and(reader.locator('[data-selected="true"]')).waitFor();
    assert.notEqual(await background(narration), neutralHover);
    assert.deepEqual(await outline(narration), { boxShadow: "none", outlineStyle: "none" });
    await row.focus();
    await page.keyboard.press("Tab");
    assert.equal(await first.evaluate((element) => document.activeElement === element), true);
    assert.equal((await outline(first)).outlineStyle, "solid", "tab focus still draws an outline");
    await float.getByText("阿岚", { exact: true }).waitFor();
    await page.keyboard.press("Escape");


    await first.click({ button: "right" });
    await lineFloat.getByText("第 2 行", { exact: true }).waitFor();
    await lineFloat.getByRole("button", { name: "从此行分章" }).waitFor();
    await page.keyboard.press("Escape");
    await row.press("Shift+F10");
    await lineFloat.getByText("第 2 行", { exact: true }).waitFor();
    await page.keyboard.press("Escape");

    await display.click();
    await option("显示行号").click();
    await page.keyboard.press("Escape");
    const number = row.getByRole("button", { name: "选择第 2 行", exact: true });
    await number.waitFor();
    const readerBox = await reader.boundingBox();
    const numberBox = await number.boundingBox();
    const firstWithNumbers = await first.boundingBox();
    assert.ok(firstWithNumbers.x > firstBounds.x, "hiding numbers makes more room for text");
    assert.ok(Math.abs(numberBox.x - readerBox.x) <= 2, "line numbers stay pinned to the left edge of the reader");
    assert.ok(firstWithNumbers.x >= numberBox.x + numberBox.width + 8, "line numbers keep breathing room from manuscript text");
    await number.press("Enter");
    await lineFloat.getByText("第 2 行", { exact: true }).waitFor();
    await page.keyboard.press("Escape");

    await display.click();
    assert.equal(await option("显示角色标记").getAttribute("aria-checked"), "true");
    await option("显示角色标记").click();
    await page.keyboard.press("Escape");
    assert.equal(await reader.locator('[data-slot="speaker-inline"]').filter({ hasText: "未知" }).count(), 0);
    assert.equal(await row.locator(".source-speaker").count(), 0);

    await page.getByRole("button", { name: "下一章", exact: true }).click();
    await (await chapterTask(page, "分析本章角色")).click();
    await reader.locator('[data-source-row="5"] [data-segment-id]').first().waitFor();
    assert.equal(await reader.locator('[data-source-row="5"] [data-slot^="speaker-"]').count(), 0);
    await display.click();
    assert.equal(await option("显示角色标记").getAttribute("aria-checked"), "false");
    await option("显示角色标记").click();
    await reader.locator('[data-source-row="5"] .source-speaker[aria-description="阿岚"]').waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "工程角色", exact: true }).click();
    const role = page.locator("[data-character-directory-row]").filter({ hasText: "阿岚" });
    await role.locator(dot).waitFor();
    assert.equal(await role.locator(dot).getAttribute("data-speaker-color"), speakerColor);
    assert.equal(await role.locator(dot).evaluate((element) => getComputedStyle(element).backgroundColor), colorToken);
    await role.click();
    const detailDot = page.getByRole("heading", { name: "阿岚", exact: true }).locator(dot);
    await detailDot.waitFor();
    assert.equal(await detailDot.getAttribute("data-speaker-color"), speakerColor);
    assert.deepEqual(errors, []);
  });
}
