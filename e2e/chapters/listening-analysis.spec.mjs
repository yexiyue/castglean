import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const bannerSelector = '[data-slot="listening-batch-banner"]';
const cardSelector = '[data-slot="listening-batch-card"]';
const projectRoute = "/project/fixture-project?fixture=desktop&analysis=1&audio=1&batchAnalysis=1";

async function queue(page) {
  await page.locator('[data-action="playback-queue"]:visible').press("Enter");
  return page.locator('[data-slot="playback-queue-panel"]');
}

for (const [locale, theme, width] of [["zh", "light", 1350], ["en", "dark", 560]]) {
  test(`analysis progress renders inline in the queue and non-blocking assistant banner (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 690 });
    await page.goto(`${projectRoute}&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const composer = page.getByRole("textbox", { name: /^(工程问题或补充说明|Project question or additional details)$/ });
    await composer.fill("Keep the draft");
    const reading = page.locator("main[data-chapter-id]");
    const chapter = await reading.getAttribute("data-chapter-id");

    const banner = page.locator(bannerSelector);
    await expect(banner).toBeVisible();
    await expect(banner).toHaveAttribute("data-batch-id", "batch");
    await expect(banner).toContainText(locale === "zh" ? "正在标注" : "Annotating");
    await expect(banner).toContainText(locale === "zh" ? "1 / 8" : "1 of 8 text windows complete");
    await expect(composer).toBeVisible();
    await expect(composer).toHaveValue("Keep the draft");
    await expect(reading).toHaveAttribute("data-chapter-id", chapter);
    expect(await page.evaluate(() => window.fixture.calls.some(({ command }) => ["agent_start", "listening_batch_start"].includes(command)))).toBe(false);

    await page.evaluate(() => {
      window.fixture.batchWindows = 3;
      window.fixture.batchAnalysisStage = "review";
    });
    await expect(banner).toContainText(locale === "zh" ? "正在预审" : "Reviewing");
    await expect(banner).toContainText(locale === "zh" ? "3 / 8" : "3 of 8 text windows complete");

    const panel = await queue(page);
    await expect(panel.getByRole("status")).toContainText("1/3");
    await expect(panel.getByRole("button", { name: locale === "zh" ? "查看分析" : "View analysis" })).toHaveCount(0);
    const inlineTask = panel.locator('[data-analysis-job="batch-analysis-1"]');
    await expect(inlineTask).toBeVisible();
    await expect(inlineTask).toContainText(locale === "zh" ? "正在预审" : "Reviewing");
    await expect(inlineTask).toContainText(locale === "zh" ? "3 / 8" : "3 of 8 text windows complete");
    await testInfo.attach(`listening-analysis-${locale}`, { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();

    if (locale === "zh") {
      await page.evaluate(() => { window.fixture.holdBatchAnalysis = "batch-analysis-1"; });
      await expect.poll(() => page.evaluate(() => Boolean(window.fixture.releaseBatchAnalysis))).toBe(true);
      await page.evaluate(() => {
        window.fixture.batchCurrentChapter = 2;
        window.fixture.batchAnalysisStage = "analysis";
      });
      await expect(banner.locator("[data-analysis-job]")).toHaveAttribute("data-analysis-job", "batch-analysis-2");
      await expect(banner).toContainText("0 / 4");
      await page.evaluate(() => window.fixture.releaseBatchAnalysis());
      await expect(banner).not.toContainText("3 / 8");
      await page.evaluate(() => { window.fixture.batchStatus = "stopped"; });
      await expect(banner).toContainText("已停止");
      await expect(banner.locator("[data-analysis-job]")).toHaveCount(0);
      await banner.getByRole("button", { name: "关闭提示" }).click();
      await expect(banner).toHaveCount(0);

      await page.evaluate(() => {
        window.fixture.batchStatus = "running";
        window.fixture.batchCurrentChapter = 2;
      });
      await expect(banner).toBeVisible();
      await page.evaluate(() => {
        window.fixture.batchCurrentChapter = 3;
        window.fixture.batchStatus = "finished";
      });
      await expect(banner).toHaveCount(0);
    }

    await expect(composer).toHaveValue("Keep the draft");
  });
}

test("the initiating assistant reply shows the batch card alongside the banner", async ({ page }) => {
  await page.goto(`${projectRoute}&batchFromAssistant=1`);
  await openRightView(page, "assistant");
  const composer = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await composer.fill("从本章连续听三章");
  await composer.press("Enter");
  const card = page.getByRole("log").locator(cardSelector);
  await expect(card).toBeVisible();
  const batchId = await page.evaluate(() => window.fixture.listeningBatchId);
  await expect(card).toHaveAttribute("data-batch-id", batchId);
  await expect(card).toContainText("1 / 8");
  const banner = page.locator(bannerSelector);
  await expect(banner).toHaveAttribute("data-batch-id", batchId);
  await page.evaluate(() => {
    window.fixture.batchWindows = 2;
    window.fixture.batchAnalysisStage = "review";
  });
  await expect(card).toContainText("正在预审");
  await expect(card).toContainText("2 / 8");
  await expect(banner).toContainText("正在预审");
  await expect(banner).toContainText("2 / 8");
});

test("the banner follows the admitted run status until it waits for audio", async ({ page }) => {
  await page.goto(projectRoute);
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "queued"; });
  await openRightView(page, "assistant");
  const banner = page.locator(bannerSelector);
  await expect(banner).toContainText("等待开始");
  await expect(banner).not.toContainText("1 / 8");
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "running"; });
  await expect(banner).toContainText("正在标注");
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "succeeded"; });
  await expect(banner).toContainText("分析已完成");
  await expect(banner).not.toContainText("正在保存分析结果");
  await page.evaluate(() => { window.fixture.batchChapterStage = "waiting_for_audio"; });
  await expect(banner).toContainText("等待生成音频");
  await expect(banner.locator("[data-analysis-job]")).toHaveCount(0);
});

test("cross-project playback queue shows inline analysis without leaving the current book", async ({ page }) => {
  await page.goto(`${projectRoute.replace("/fixture-project", "/fixture-other")}&batchCrossProject=1`);
  await expect(page.locator("main[data-chapter-id]")).toBeVisible();
  await page.evaluate(() => window.fixture.notifyListeningBatch("batch"));
  await expect(page.locator('[data-slot="playback-status"]')).toContainText("1/3");
  const panel = await queue(page);
  await expect(panel.getByRole("button", { name: "查看分析" })).toHaveCount(0);
  const inlineTask = panel.locator('[data-analysis-job="batch-analysis-1"]');
  await expect(inlineTask).toBeVisible();
  await expect(inlineTask).toContainText("正在标注");
  await expect(inlineTask).toContainText("1 / 8");
  await expect(page).toHaveURL(/\/project\/fixture-other(?:\?|$)/);
});

test("bottom bar shows live analysis stage and window count while waiting for first chapter", async ({ page }) => {
  await page.goto(projectRoute);
  await expect(page.locator("main[data-chapter-id]")).toBeVisible();
  await page.evaluate(() => {
    window.fixture.singleBatch = {
      id: "waiting-batch",
      projectId: "fixture-project",
      mode: "multi_role",
      status: "running",
      total: 1,
      ready: 0,
      failed: 0,
      analysisJobs: {
        "chapter-0": { id: "batch-analysis-1", status: "running" },
      },
      chapters: [
        {
          chapterId: "chapter-0",
          title: "第 1 章 山海之间的来客与归途",
          stage: "analyzing",
          runId: null,
          error: null,
        },
      ],
    };
    window.fixture.notifyListeningBatch("waiting-batch");
  });
  const status = page.locator('[data-slot="playback-status"]');
  await expect(status).toContainText("正在标注 1/8");
  await page.evaluate(() => {
    window.fixture.batchWindows = 3;
    window.fixture.batchAnalysisStage = "review";
  });
  await expect(status).toContainText("正在预审 3/8");
  await page.evaluate(() => {
    window.fixture.singleBatch.analysisJobs["chapter-0"].status = "succeeded";
    window.fixture.notifyBatchChange("waiting-batch");
  });
  await expect(status).toContainText("分析已完成");
});
