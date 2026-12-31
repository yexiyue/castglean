import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

const model = "roberta-multilabel-28-3-classes";
const name = "Liudev RoBERTa";

test("emotion resources use the model center download and verification flow", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 1024, height: 680 } });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const commands = () => page.evaluate(() => window.fixture.calls
    // Opening missing-model details also checks for removable partial files.
    .filter(({ command, args }) => args?.backend === "emotion" && command !== "has_model_residue")
    .map(({ command, args }) => [command, args.model]));

  await page.goto("/models?fixture=desktop&emotionModel=1&recommendationDiskBlock=1");
  await button("Kokoro").waitFor();
  await expect(button(name)).toHaveCount(0);
  const blocked = page.locator('[data-slot="model-recommendation-blocked"]');
  await expect(blocked).toBeVisible();
  const search = page.getByRole("searchbox", { name: "搜索模型" });
  await search.fill("Kokoro");
  await page.getByRole("tab", { name: "分析模型" }).click();
  await expect(search).toHaveValue("");
  await expect(blocked).toHaveCount(0);
  await expect(button("朗读设置")).toHaveCount(0);
  await expect(button("存储管理")).toBeVisible();
  await expect(button("Kokoro")).toHaveCount(0);
  await expect(page.locator("thead")).not.toContainText("音色");
  await search.fill("Kokoro");
  await expect(page.getByText("没有匹配的模型")).toBeVisible();
  await page.locator('[data-app-state="search"]').getByRole("button", { name: "清除搜索" }).click();
  await expect(button(name)).toBeVisible();
  await search.fill("情绪");
  await expect(button(name)).toBeVisible();
  await button("卡片视图").click();
  await button(name).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog).toContainText("在「本书音频设置」中开启「自动朗读风格」");
  await expect(dialog).toContainText("按情绪朗读旁白和台词");
  await expect(dialog).not.toContainText("声音能力");
  expect(await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "subscribe_model_resources").length)).toBe(1);
  expect(await commands()).toEqual([]);

  await button("准备模型").click();
  await expect(button("开始准备")).toBeEnabled();
  expect(await commands()).toEqual([["model_preparation_plan", model]]);
  await button("开始准备").click();
  await button("取消下载").click();
  await button("准备模型").click();
  await button("开始准备").click();
  await button("暂停下载").click();
  await button("继续下载").click();
  await button("开始准备").click();
  await expect(dialog).toContainText("已就绪");
  await expect(dialog).not.toContainText(/创建音色|文字设计|音色克隆|浏览预置音色/);
  await button("验证可用性").click();
  await expect.poll(commands).toEqual([
    "model_preparation_plan", "prepare_model", "cancel_prepare",
    "model_preparation_plan", "prepare_model", "pause_prepare",
    "model_preparation_plan", "prepare_model", "verify_model",
  ].map((command) => [command, model]));

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(search).toHaveValue("情绪");
  await page.getByRole("tab", { name: "语音合成" }).click();
  await expect(search).toHaveValue("");
  await expect(button(name)).toHaveCount(0);
  await button("Kokoro").click();
  await expect(page.getByRole("dialog", { name: "Kokoro" })).toContainText("声音能力");
  await expect(dialog).toHaveCount(0);
});

test("analysis deep links retain category and keep the ready model out of voice selection", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage({ viewport: { width: 720, height: 580 } });
  await page.goto(`/models?fixture=desktop&emotionModel=ready&locale=en&theme=dark&model=emotion%2F${model}`);
  const dialog = page.getByRole("dialog", { name });
  await dialog.waitFor();
  await expect(dialog).toContainText("Emotion classification");
  await expect(dialog).toContainText("Automatic narration style");
  await expect(dialog).toContainText("when identifying speakers");
  await expect(dialog.getByRole("button", { name: "Verify availability" })).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("tab", { name: "Analysis models" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.goto("/voices?fixture=desktop&emotionModel=ready");
  await page.getByText("Heart", { exact: true }).first().waitFor();
  await page.getByRole("combobox", { name: "选择模型" }).click();
  await expect(page.getByRole("option", { name: "Kokoro", exact: true })).toBeVisible();
  await expect(page.getByRole("option", { name })).toHaveCount(0);
});

test("empty analysis catalog has its own message", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage();
  await page.goto("/models?fixture=desktop");
  const search = page.getByRole("searchbox", { name: "搜索模型" });
  await search.fill("Kokoro");
  await page.getByRole("tab", { name: "音色设计" }).click();
  await expect(search).toHaveValue("Kokoro");
  await page.getByRole("tab", { name: "语音合成" }).click();
  await expect(search).toHaveValue("Kokoro");
  await page.getByRole("tab", { name: "分析模型" }).click();
  await expect(page.getByText("暂无分析模型")).toBeVisible();
  await expect(page.getByText("本构建没有编译进任何模型")).toHaveCount(0);
});

test("a cache change supersedes a pending scan of the previous Hub directory", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const subscriptions = () => page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "subscribe_model_resources").length);
  const analysis = page.getByRole("tab", { name: "分析模型" });
  await page.goto("/models?fixture=desktop&emotionModel=ready&storageFixture=1");
  await analysis.click();
  await expect(page.locator("tbody")).toContainText("已就绪");
  await button("存储管理").click();
  await page.getByRole("combobox", { name: "下载策略" }).click();
  await page.getByRole("option", { name: /指定镜像/ }).click();
  await button("保存设置").click();
  await expect(page.getByText("已保存，对后续任务生效。")).toBeVisible();
  expect(await subscriptions()).toBe(1);

  await page.evaluate(() => {
    window.fixture.delayNextModelRead = true;
    window.fixture.modelChannel.onmessage({
      type: "update",
      update: { backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1, state: "Ready" },
    });
  });
  await page.waitForFunction(() => !!window.fixture.releaseModelRead);
  await button("选择模型缓存目录").click();
  await button("保存设置").click();
  await expect.poll(subscriptions).toBe(3);
  await button("退出设置").click();
  await analysis.click();
  await expect(page.locator("tbody")).toContainText("未下载");

  await page.evaluate(() => window.fixture.releaseModelRead());
  await page.waitForFunction(() => window.fixture.calls.some(({ command, args }) =>
    command === "unsubscribe_model_resources" && args.subscription === 2));
  await expect(page.locator("tbody")).toContainText("未下载");
  await expect(button(name)).toBeVisible();
});

test("verification failure rescans missing files and unknown sizes never show as zero", async ({ flowBrowser: browser }) => {
  const page = await browser.newPage();
  await page.goto(`/models?fixture=desktop&emotionModel=ready&emotionFilesRemoved=1&model=emotion%2F${model}`);
  const dialog = page.getByRole("dialog", { name });
  await dialog.getByRole("button", { name: "验证可用性" }).click();
  await expect(dialog.getByRole("button", { name: "准备模型" })).toBeVisible();
  await expect(dialog).toContainText("未下载");
  await page.evaluate((model) => {
    window.fixture.modelChannel.onmessage({
      type: "update", update: { backend: "emotion", model, task_id: 1, sequence: 1,
        state: { Failed: { error: "Cache", missing_bytes: 0 } } },
    });
  }, model);
  await expect(dialog.getByRole("button", { name: "重试准备" })).toBeVisible();
  await expect(dialog.locator('[data-slot="model-properties"]')).not.toContainText("0 B");
});
