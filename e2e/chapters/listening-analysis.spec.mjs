import { expect, test } from "@playwright/test";
import { chapterTask, expandChapterTrack, openRightView } from "../chapter-task.mjs";

const cardSelector = '[data-slot="listening-batch-card"]';
const projectRoute = "/project/fixture-project?fixture=desktop&analysis=1&audio=1&batchAnalysis=1";

async function queue(page) {
  await page.locator('[data-action="playback-queue"]:visible').press("Enter");
  return page.locator('[data-slot="playback-queue-panel"]');
}

for (const [locale, theme, width] of [["zh", "light", 1350], ["en", "dark", 560]]) {
  test(`the playback queue opens analysis without changing the reader or assistant draft (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 690 });
    await page.goto(`${projectRoute}&locale=${locale}&theme=${theme}`);
    await openRightView(page, "assistant");
    const composer = page.getByRole("textbox", { name: /^(工程问题或补充说明|Project question or additional details)$/ });
    await composer.fill("Keep the draft");
    const reading = page.locator("main[data-chapter-id]");
    const chapter = await reading.getAttribute("data-chapter-id");

    const panel = await queue(page);
    await expect(panel.getByRole("status")).toContainText("1/3");
    await panel.getByRole("button", { name: locale === "zh" ? "查看分析" : "View analysis" }).press("Enter");
    const heading = page.getByRole("heading", { name: locale === "zh" ? "连续收听" : "Continuous listening", exact: true });
    await expect(heading).toBeFocused();
    await expect(panel).toBeHidden();
    const card = page.locator(cardSelector);
    await expect(card).toHaveAttribute("data-batch-id", "batch");
    await expect(card).toContainText(locale === "zh" ? "正在标注" : "Annotating");
    await expect(card).toContainText(locale === "zh" ? "1 / 8" : "1 of 8 text windows complete");
    await expect(reading).toHaveAttribute("data-chapter-id", chapter);
    expect(await page.evaluate(() => window.fixture.calls.some(({ command }) => ["agent_start", "listening_batch_start"].includes(command)))).toBe(false);

    await page.evaluate(() => {
      window.fixture.batchWindows = 3;
      window.fixture.batchAnalysisStage = "review";
    });
    await expect(card).toContainText(locale === "zh" ? "正在预审" : "Reviewing");
    await expect(card).toContainText(locale === "zh" ? "3 / 8" : "3 of 8 text windows complete");
    await testInfo.attach(`listening-analysis-${locale}`, { body: await page.screenshot(), contentType: "image/png" });

    if (locale === "zh") {
      await page.evaluate(() => { window.fixture.holdBatchAnalysis = "batch-analysis-1"; });
      await expect.poll(() => page.evaluate(() => Boolean(window.fixture.releaseBatchAnalysis))).toBe(true);
      await page.evaluate(() => {
        window.fixture.batchCurrentChapter = 2;
        window.fixture.batchAnalysisStage = "analysis";
      });
      await expect(card.locator("[data-analysis-job]")).toHaveAttribute("data-analysis-job", "batch-analysis-2");
      await expect(card).toContainText("0 / 4");
      await page.evaluate(() => window.fixture.releaseBatchAnalysis());
      await expect(card).not.toContainText("3 / 8");
      await page.evaluate(() => { window.fixture.batchStatus = "stopped"; });
      await expect(card).toContainText("已停止");
      await expect(card.locator("[data-analysis-job]")).toHaveCount(0);
    }

    await page.getByRole("button", { name: locale === "zh" ? "返回会话" : "Back to conversation" }).press("Enter");
    await expect(composer).toHaveValue("Keep the draft");
  });
}

test("the initiating assistant reply shows the same batch card", async ({ page }) => {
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
  await page.evaluate(() => {
    window.fixture.batchWindows = 2;
    window.fixture.batchAnalysisStage = "review";
  });
  await expect(card).toContainText("正在预审");
  await expect(card).toContainText("2 / 8");

  const panel = await queue(page);
  await panel.getByRole("button", { name: "查看分析" }).click();
  await expect(page.locator(`${cardSelector}:visible`)).toHaveAttribute("data-batch-id", batchId);
  await expect(page.locator(`${cardSelector}:visible`)).toContainText("2 / 8");
  await page.getByRole("button", { name: "返回会话" }).click();
  await expect(card).toBeVisible();
});

test("the card follows the admitted run status until it waits for audio", async ({ page }) => {
  await page.goto(projectRoute);
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "queued"; });
  const panel = await queue(page);
  await panel.getByRole("button", { name: "查看分析" }).click();
  const card = page.locator(cardSelector);
  await expect(card).toContainText("等待开始");
  await expect(card).not.toContainText("1 / 8");
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "running"; });
  await expect(card).toContainText("正在标注");
  await page.evaluate(() => { window.fixture.batchAnalysisStatus = "succeeded"; });
  await expect(card).toContainText("分析已完成");
  await expect(card).not.toContainText("正在保存分析结果");
  await page.evaluate(() => { window.fixture.batchChapterStage = "waiting_for_audio"; });
  await expect(card).toContainText("等待生成音频");
  await expect(card.locator("[data-analysis-job]")).toHaveCount(0);
});

test("opening the playing book's analysis preserves the previous book's reading position", async ({ page }) => {
  await page.goto(`${projectRoute.replace("/fixture-project", "/fixture-other")}&batchCrossProject=1&continuousReader=1`);
  const source = page.locator('[data-slot="source-scroll"]');
  await expect(source.locator('[data-source-row="12"]')).toBeAttached();
  await source.evaluate((viewport) => {
    const row = viewport.querySelector('[data-source-row="12"]');
    viewport.scrollTop += row.getBoundingClientRect().top - viewport.getBoundingClientRect().top + 18;
  });
  const firstVisibleLine = () => source.evaluate((viewport) => {
    const top = viewport.getBoundingClientRect().top;
    return [...viewport.querySelectorAll("[data-source-row]")]
      .find((row) => row.getBoundingClientRect().bottom > top)?.dataset.sourceRow;
  });
  await expect.poll(firstVisibleLine).toBe("12");
  await page.evaluate(() => window.fixture.notifyListeningBatch("batch"));
  const panel = await queue(page);
  await panel.getByRole("button", { name: "查看分析" }).click();
  await expect(page).toHaveURL(/\/project\/fixture-project(?:\?|$)/);
  await expect(page.locator(cardSelector)).toHaveAttribute("data-batch-id", "batch");
  await expect(page.getByRole("heading", { name: "连续收听", exact: true })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/\/project\/fixture-other(?:\?|$)/);
  await expect.poll(firstVisibleLine).toBe("12");
});

test("a blocked analysis navigation does not open the card on a later visit", async ({ page }) => {
  test.setTimeout(45_000);
  await page.goto(`${projectRoute}&batchCrossProject=1&batchFromAssistant=1`);
  await (await chapterTask(page, "分析本章角色")).click();
  await page.locator("[data-segment-id]").first().waitFor();
  await (await chapterTask(page, "生成本章音频")).click();
  const track = page.getByRole("region", { name: "章节音频轨道" });
  if (!(await track.locator('[data-unit-index="0"]').isVisible())) await expandChapterTrack(page);
  await track.locator('[data-unit-index="0"]').click();
  await track.getByRole("button", { name: "片段 1 后的停顿", exact: true }).click();
  const seconds = page.getByRole("spinbutton", { name: "额外停顿（秒）" });
  await page.evaluate(() => {
    window.fixture.failPause = true;
    window.fixture.batchProjectId = "fixture-other";
    window.fixture.listeningBatchId = "batch";
    window.fixture.notifyListeningBatch("batch", "fixture-other");
  });
  await seconds.fill("0.7");
  const panel = await queue(page);
  await panel.getByRole("button", { name: "查看分析" }).click();
  await expect(track.getByRole("alert")).toBeVisible();
  await expect(page).toHaveURL(/\/project\/fixture-project(?:\?|$)/);
  await expect(page.locator(cardSelector)).toHaveCount(0);

  await page.evaluate(() => { window.fixture.failPause = false; });
  await track.getByRole("button", { name: "重试停顿操作", exact: true }).click();
  await expect(track.getByRole("alert")).toHaveCount(0);
  await page.getByRole("link", { name: "工程首页", exact: true }).click();
  await page.getByRole("link", { name: /另一册连播/ }).first().click();
  await expect(page).toHaveURL(/\/project\/fixture-other(?:\?|$)/);
  await expect(page.locator("main[data-chapter-id]")).toBeVisible();
  await expect(page.locator(cardSelector)).toHaveCount(0);
});
