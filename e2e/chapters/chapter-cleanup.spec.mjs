import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

test("reviewed cleanup preserves body duplicates and restores a selected exclusion", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&chapterCleanup=1&theme=dark");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("/split");
  await input.press("Enter");

  const review = page.getByRole("dialog", { name: "检查分章" });
  await expect(review.getByRole("tab", { name: "建议排除（2）" })).toBeVisible();
  await expect(review.getByRole("checkbox", { name: /前置广告/ })).toBeChecked();
  await expect(review.getByRole("checkbox", { name: /仅含重复标题/ })).toBeChecked();
  await review.screenshot({ path: testInfo.outputPath("chapter-cleanup.png"), animations: "disabled" });

  await review.getByRole("tab", { name: "重号提醒（1）" }).click();
  await expect(review.getByText("第7章 来客", { exact: true })).toBeVisible();
  await expect(review.getByText("第7章 归途", { exact: true })).toBeVisible();
  await expect(review.getByRole("button", { name: /确认排除/ })).toHaveCount(0);
  await review.getByRole("tab", { name: "建议排除（2）" }).click();
  await review.getByRole("listitem").filter({ hasText: "第2章 长街" }).getByRole("checkbox").uncheck();
  await review.getByRole("button", { name: "确认排除（1）" }).click();
  await expect(review.getByRole("tab", { name: "已排除（1）" })).toBeVisible();
  await review.getByRole("tab", { name: "已排除（1）" }).click();
  await expect(review.getByText("前置内容", { exact: true })).toBeVisible();
  await review.getByRole("button", { name: "关闭", exact: true }).click();
  const directory = page.getByRole("button", { name: "目录", exact: true });
  if (await directory.getAttribute("aria-expanded") === "false") await directory.click();
  await expect(page.getByRole("treeitem", { name: /前置内容/ })).toHaveCount(0);
  await expect(page.getByRole("main", { name: "章节工作台" })).toHaveAttribute("data-chapter-id", "chapter-1");

  const openFromDirectory = async () => {
    await page.getByRole("button", { name: "目录选项", exact: true }).click();
    await page.getByRole("dialog", { name: "目录选项", exact: true }).getByRole("button", { name: "检查分章", exact: true }).click();
  };
  await openFromDirectory();
  await review.getByRole("tab", { name: "已排除（1）" }).click();
  await review.getByRole("listitem").filter({ hasText: "前置内容" }).getByRole("checkbox").check();
  await review.getByRole("button", { name: "恢复所选（1）" }).click();
  await expect(review.getByRole("tab", { name: "已排除（0）" })).toBeVisible();
  await review.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(page.getByRole("treeitem", { name: /前置内容/ })).toBeVisible();
  await openFromDirectory();
  await review.getByRole("tab", { name: "重号提醒（1）" }).click();
  await review.getByRole("button", { name: /定位原文 第7章 来客/ }).click();
  await expect(page.getByRole("main", { name: "章节工作台" })).toHaveAttribute("data-chapter-id", "chapter-4");
  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter(({ command }) => command === "local_project_edit").map(({ args }) => args.edit)).toEqual([
    { kind: "chapter_cleanup", excludeIds: ["chapter-0"], restoreIds: [] },
    { kind: "chapter_cleanup", excludeIds: [], restoreIds: ["chapter-0"] },
  ]);
  expect(calls.some(({ command }) => command === "agent_start")).toBe(false);
});
