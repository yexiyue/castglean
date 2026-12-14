import { expect, test } from "@playwright/test";
import { chapterTask, continueAiSplitCheck, openRightView } from "../chapter-task.mjs";

test("shared assistant commands analyze the selected chapter in the role center and start casting in the chapter workspace", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&theme=light");
  await page.getByRole("treeitem", { name: /第2章 山雨/ }).click();
  const navigation = page.getByRole("navigation", { name: "工程导航" });
  await navigation.getByRole("button", { name: "工程角色", exact: true }).click();
  await openRightView(page, "assistant");

  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  const menu = page.getByRole("listbox", { name: "助手命令" });
  const log = page.getByRole("log");
  await input.fill("/analyze");
  await expect(menu.getByRole("option")).toHaveText("分析本章角色/analyze");
  await input.press("Enter");
  await expect(log.getByRole("button", { name: "查看归属", exact: true })).toBeVisible();
  await input.fill("/split");
  await menu.getByRole("option", { name: "检查分章 /split" }).click();
  await continueAiSplitCheck(page);
  await expect(log.locator("[data-split-review-card]")).toBeVisible();
  await expect(page.locator('[data-slot="character-directory"]')).toBeVisible();

  await navigation.getByRole("button", { name: "章节制作", exact: true }).click();
  await openRightView(page, "assistant");
  await expect(log.getByRole("button", { name: "查看归属", exact: true })).toBeVisible();
  await input.fill("/");
  await expect(menu.getByRole("option")).toHaveText([
    "重新分析/analyze",
    "分析本章情绪/emotion",
    "检查分章/split",
    "推荐绑定音色/cast",
    "AI 设计音色/design-voices",
  ]);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await menu.screenshot({ path: testInfo.outputPath("chapter-assistant-commands.png"), animations: "disabled" });

  await menu.getByRole("option", { name: "推荐绑定音色 /cast" }).click();
  await expect(input).toHaveValue("");
  await input.fill("/design-voices");
  await expect(menu.getByRole("option")).toHaveText("AI 设计音色/design-voices");
  await input.press("Enter");
  const starts = () => page.evaluate(() => window.fixture.calls
    .filter(({ command }) => command === "agent_start")
    .map(({ args }) => args.request));
  await expect.poll(async () => (await starts()).length).toBe(4);
  const [analysis, split, cast, design] = await starts();
  expect(analysis.workspaceContext).toMatchObject({ action: "analyze", chapterId: "chapter-1" });
  expect(split.input.threadId).toBe(analysis.input.threadId);
  expect(split.input.messages.at(-1).content).toContain("请检查全书分章结构");
  for (const request of [cast, design]) {
    expect(request.workspaceContext).toMatchObject({ action: "cast", chapterId: null });
    expect(request.input.threadId).toBe(analysis.input.threadId);
  }
  expect(cast.input.messages.at(-1).content).toContain("从现有音色目录推荐合适的绑定候选");
  expect(design.input.messages.at(-1).content).toContain("设计新音色，提供设计草稿供我审阅");
  await expect(navigation.getByRole("button", { name: "章节制作", exact: true })).toHaveAttribute("aria-current", "page");
});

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
    const log = page.getByRole("log");
    await expect(log.getByText("合成任务说明，已有内容保留。", {exact:true})).toHaveCount(1);
    await expect(log.locator('[data-slot="reply-status"]')).toHaveCount(1);
    await expect(log.locator('[data-slot="reply-status"]')).toContainText("工作中");
    await expect(log.locator("[data-analysis-job]")).toHaveCount(0);
    await log.getByRole("button", { name: "思考", exact: true }).click();
    await expect(log.getByText("按段落核对旁白和台词。", {exact:true})).toBeVisible();
    await expect(log.getByText("提交分析结果", {exact:true})).toBeVisible();
    await page.getByRole("treeitem", { name: /第2章 山雨/ }).click();
    await expect(log.locator('[data-slot="reply-status"]')).toContainText("工作中");
  });
}

test("the inspector follows the frozen chapter without another chat update", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 720 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&agentScenario=running&analysisTaskRouted=1");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("分析当前章");
  await input.press("Enter");
  await expect(page.getByRole("log").locator('[data-slot="reply-status"]')).toContainText("工作中");
  await openRightView(page, "inspector");
  await expect(page.getByText(/正在预审 · 54s/)).toBeVisible();
  await page.getByRole("treeitem", { name: /第2章 山雨/ }).click();
  await page.evaluate(() => {
    window.fixture.analysisReadFailures = 2;
    window.fixture.analysisStage = "analysis";
  });
  await expect(page.getByText("暂时无法读取分析进度")).toBeVisible();
  await expect(page.getByText(/正在标注 · 54s/)).toBeVisible();
  const { targets, starts } = await page.evaluate(() => ({
    targets: window.fixture.calls.filter(c => c.command === "chapter_analysis_progress").map(c => c.args.target),
    starts: window.fixture.calls.filter(c => c.command === "agent_start").map(c => c.args.request),
  }));
  expect(starts).toHaveLength(1);
  expect(starts[0].workspaceContext.action).toBe("auto");
  expect(targets.length).toBeGreaterThanOrEqual(2);
  for (const target of targets) {
    expect(target).toEqual({ type: "assistant", runId: starts[0].input.runId, chapterId: "chapter-0" });
  }
});

for (const [locale, running, stage] of [
  ["zh", true, "正在预审"], ["zh", false, "分析失败"],
  ["en", true, "Reviewing"], ["en", false, "Analysis failed"],
]) {
  test(`chapter lists identify the second chapter during ${stage} (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: running ? 1024 : 1180, height: 700 });
    const scenario = running ? "running" : "analysis-result";
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&analysisList=1&locale=${locale}&agentScenario=${scenario}&theme=${running ? "light" : "dark"}`);
    await openRightView(page, "assistant");
    const input = page.getByRole("textbox", { name: locale === "zh" ? "工程问题或补充说明" : "Project question or additional details" });
    await input.fill("分析第一章和第二章");
    await input.press("Enter");
    const log = page.getByRole("log");
    await expect(log.getByText(`第2章 山雨 · ${stage}`, {exact: true})).toBeVisible();
    await expect(log).not.toContainText("fixture-private-error");
    if (!running) await expect(log.getByRole("button", {name: locale === "zh" ? "查看归属" : "View speaker assignments", exact: true})).toHaveCount(1);
    await log.screenshot({path: testInfo.outputPath("chapter-list.png"), animations:"disabled"});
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
  const process = card.getByRole("button", { name: "View activity", exact: true });
  await expect(process).toHaveAttribute("aria-expanded", "false");
  await expect(card.getByText("Analysis saved. It updated manual attributions. You can undo this change.")).toBeVisible();
  await process.click();
  await expect(card.getByText("合成任务说明，已有内容保留。", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "View speaker assignments", exact: true })).toHaveCount(1);
  await process.click();
  await card.getByRole("button", { name: "View speaker assignments", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Type", exact: true })).toHaveValue("speech");
  await expect(page.getByRole("region", { name: "Source reader" }).locator("mark")).toContainText("我们走吧");
});
