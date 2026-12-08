import { expect, test } from "@playwright/test";

test("chapter groups span sources, preserve volumes and keep keyboard navigation", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&chapterDirectory=1&theme=dark");

  const tree = page.getByRole("tree", { name: "章节树" });
  const row = (name) => tree.getByRole("treeitem", { name, exact: typeof name === "string" });
  const headings = tree.locator('[role="treeitem"][aria-expanded]');
  const chapterTitles = tree.locator('[role="treeitem"]:not([aria-expanded])').locator("span:last-child");
  const orderedTitles = [
    "前置内容", "第九十九章 山雨", "Chapter C The Crossing", "第１０２章 来客",
    "【250】归途", "Chapter 301 North", "Chapter 250 Return", "Chapter 999 (Unnumbered)",
  ];
  const selectedChapter = (id) => page.locator(`main[data-chapter-id="${id}"]`);
  const trigger = page.getByRole("button", { name: "目录选项", exact: true });
  const options = page.getByRole("form", { name: "目录选项" });
  const enabled = options.getByRole("checkbox", { name: "按章号分组" });
  const size = options.getByRole("textbox", { name: "每组章数" });
  const save = options.getByRole("button", { name: "保存", exact: true });

  await expect(headings).toHaveText(["作者原卷"]);
  await expect(chapterTitles).toHaveText(orderedTitles);
  await expect(row(/Chapter C The Crossing/)).toHaveAttribute("aria-level", "1");
  await expect(row(/Chapter 301 North/)).toHaveAttribute("aria-level", "2");

  await trigger.focus();
  await trigger.press("Enter");
  await expect(size).toHaveValue("100");
  await expect(size).toBeDisabled();
  await enabled.focus();
  await enabled.press("Space");
  await expect(enabled).toBeChecked();
  for (const invalid of ["", "0", "-5", "2.5", "1e2", "10001"]) {
    await size.fill(invalid);
    await save.click();
    await expect(size).toBeFocused();
    await expect(size).toHaveAttribute("aria-invalid", "true");
    await expect(options.getByRole("alert")).toContainText("10000");
    await expect(headings).toHaveCount(1);
  }
  await size.fill("100");
  await expect(options.getByRole("alert")).toHaveCount(0);
  await size.press("Enter");
  await expect(trigger).toBeFocused();
  await expect(headings).toHaveText(["第 1–100 章", "第 101–200 章", "第 201–300 章", "作者原卷", "第 201–300 章"]);
  await expect(chapterTitles).toHaveText(orderedTitles);
  await expect(row(/前置内容/)).toHaveAttribute("aria-level", "1");
  await expect(row(/Chapter 999/)).toHaveAttribute("aria-level", "1");
  await expect(row(/第九十九章 山雨/)).toHaveAttribute("aria-setsize", "2");
  await expect(row(/Chapter C The Crossing/)).toHaveAttribute("aria-posinset", "2");
  await expect(row(/第１０２章 来客/)).toHaveAttribute("aria-setsize", "1");
  await expect(row(/Chapter 301 North/)).toHaveAttribute("aria-level", "2");

  const firstGroup = row("第 1–100 章");
  await tree.press("Home");
  await tree.press("ArrowDown");
  await tree.press("ArrowLeft");
  await expect(firstGroup).toHaveAttribute("aria-expanded", "false");
  await expect(row(/Chapter C The Crossing/)).toHaveCount(0);
  await tree.press("ArrowRight");
  await expect(firstGroup).toHaveAttribute("aria-expanded", "true");
  await tree.press("ArrowRight");
  await tree.press("ArrowDown");
  await tree.press("Enter");
  await expect(selectedChapter("chapter-100")).toBeVisible();
  await tree.press("ArrowLeft");
  await tree.press("ArrowLeft");
  await expect(firstGroup).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("button", { name: "全局搜索", exact: true }).click();
  const search = page.getByRole("combobox", { name: "全局搜索" });
  await search.fill("Crossing");
  await search.press("Enter");
  await expect(firstGroup).toHaveAttribute("aria-expanded", "true");
  await expect(row(/Chapter C The Crossing/)).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(selectedChapter("chapter-102")).toBeVisible();

  await trigger.click();
  await size.fill("50");
  await save.click();
  await expect(headings).toHaveText(["第 51–100 章", "第 101–150 章", "第 201–250 章", "作者原卷", "第 201–250 章"]);
  await expect(selectedChapter("chapter-102")).toBeVisible();
  const nav = page.getByRole("navigation", { name: "工程导航" });
  await nav.getByRole("button", { name: "制作结果" }).click();
  await nav.getByRole("button", { name: "章节制作" }).click();
  await trigger.click();
  await expect(size).toHaveValue("50");
  await enabled.uncheck();
  await save.click();
  await expect(headings).toHaveText(["作者原卷"]);
  await expect(chapterTitles).toHaveText(orderedTitles);
  await expect.poll(() => page.evaluate(() => window.fixture.unexpected)).toEqual([]);
});

test("directory options and chapter review return focus to the toolbar", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 780 });
  await page.goto("/project/fixture-project?fixture=desktop&chapterDirectory=1&locale=en&theme=light");
  const trigger = page.getByRole("button", { name: /^(Directory options|目录选项)$/ });
  await trigger.click();
  const options = page.getByRole("form", { name: /^(Directory options|目录选项)$/ });
  await expect(options).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await page.keyboard.press("Escape");
  await expect(options).toBeHidden();
  await expect(trigger).toBeFocused();

  // Opening the review discards the unapplied options and uses the local host command.
  await trigger.press("Enter");
  await options.getByRole("checkbox", { name: /^(Group by chapter number|按章号分组)$/ }).check();
  const popover = page.getByRole("dialog", { name: /^(Directory options|目录选项)$/ });
  await popover.getByRole("button", { name: "Check chapters", exact: true }).press("Enter");
  const review = page.getByRole("dialog", { name: "Check chapters", exact: true });
  await expect(review).toBeVisible();
  await expect(options).toBeHidden();
  await expect.poll(() => page.evaluate(() =>
    window.fixture.calls.some(({ command }) => command === "local_project_chapter_cleanup"),
  )).toBe(true);
  await page.keyboard.press("Escape");
  await expect(review).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(options.getByRole("checkbox", { name: /^(Group by chapter number|按章号分组)$/ })).not.toBeChecked();
});
