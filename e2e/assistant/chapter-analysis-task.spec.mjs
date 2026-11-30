import { expect, test } from "@playwright/test";
import { chapterTask, openRightView } from "../chapter-task.mjs";

for (const viaChat of [false, true]) {
  test(`chapter analysis progress belongs to its ${viaChat ? "chat-initiated" : "button-initiated"} run`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 720 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&agentScenario=running&analysisTaskReasoning=1&analysisTaskReview=1${viaChat ? "&analysisTaskRouted=1&analysisTaskSaving=1" : ""}`);
    await openRightView(page, "assistant");
    if (viaChat) {
      const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
      await input.fill("分析当前章");
      await input.press("Enter");
    } else {
      await (await chapterTask(page, "分析本章角色")).click();
    }
    const card = page.locator("[data-analysis-run]");
    await expect(card).toHaveCount(1);
    await expect(card).toContainText(viaChat ? "正在保存分析结果…" : "正在预审");
    await expect(card).toContainText(viaChat ? "已完成 3 / 3 个原文窗口" : "已完成 1 / 3 个原文窗口");
    const runId = await card.getAttribute("data-analysis-run");
    const reads = await page.evaluate(() =>
      window.fixture.calls.filter(({ command }) => command === "chapter_analysis_progress").map(({ args }) => args),
    );
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((args) => args.runId === runId && Object.keys(args).length === 1)).toBe(true);
    const log = page.getByRole("log");
    await expect(log.getByText("合成任务说明，已有内容保留。", {exact:true})).toHaveCount(1);
    const thinking = log.locator('[data-slot="reasoning-trigger"]').first();
    await thinking.click();
    await expect(log.getByText("按段落核对旁白和台词。", {exact:true})).toBeVisible();
    await log.locator('[data-slot="tool-group-trigger"]').last().click();
    await expect(log.getByText("提交分析结果", {exact:true})).toHaveCount(1);
    const title = await card.getAttribute("aria-label");
    await page.getByRole("treeitem", { name: /第2章 山雨/ }).click();
    await expect(card).toHaveAttribute("aria-label", title);
  });
}

test("an analysis started from chat opens its saved result in the reader", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 700 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&agentScenario=analysis-result&analysisTaskRouted=1&analysisOverwrite=1&locale=en&theme=dark");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "Project question or additional details" });
  await input.fill("Analyze the current chapter.");
  await input.press("Enter");
  const card = page.getByRole("log");
  await expect(card.getByText("合成任务说明，已有内容保留。", { exact: true })).toBeVisible();
  await expect(card.getByText("Analysis saved. It updated manual attributions. You can undo this change.")).toBeVisible();
  await card.getByRole("button", { name: "View speaker assignments", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Type", exact: true })).toHaveValue("speech");
  await expect(page.getByRole("region", { name: "Source reader" }).locator("mark")).toContainText("我们走吧");
});
