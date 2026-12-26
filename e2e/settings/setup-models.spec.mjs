import { expect, test } from "@playwright/test";

for (const en of [false, true]) {
  test(`onboarding recommends only speech models matching device tier (${en ? "en" : "zh"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      en ? { width: 730, height: 600 } : { width: 1080, height: 760 },
    );
    await page.goto(
      "/?fixture=desktop&empty=1&tier=standard&emotionModel=missing&asrMissing&ecapa&traits" +
        (en ? "&locale=en&theme=dark" : ""),
    );
    const nav = page.getByRole("navigation", {
      name: en ? "Setup steps" : "引导步骤",
    });
    const jump = (name) =>
      nav.getByRole("button", { name }).click({ timeout: 10000 });
    // Step 1 shows hardware profile info.
    await expect(page.getByText(/Apple M2/)).toBeVisible();

    await jump(en ? /Local models/ : /本地模型/);
    const main = page.getByRole("main").last();
    await expect(main.getByText("Kokoro", { exact: true })).toBeVisible();
    await expect(
      main.locator('[data-slot="setup-device-summary"]'),
    ).toContainText("Apple M2");
    // Non-speech models are excluded from onboarding and deferred to feature touchpoints.
    for (const hidden of [
      "Liudev RoBERTa",
      "Qwen3-ASR",
      "ECAPA-TDNN",
      "Speaker Age",
      "Qwen Voice Design",
    ]) {
      await expect(main.getByText(hidden, { exact: true })).toHaveCount(0);
    }
    await expect(main.getByRole("listitem")).toHaveCount(1);
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath("local.png") });
    expect(
      await page.evaluate(() =>
        window.fixture.calls.some((c) => c.command === "voice_studio_snapshot"),
      ),
    ).toBe(false);
    await jump(en ? /Online LLM/ : /在线 LLM/);
    await expect(
      main.getByRole("listitem").filter({ hasText: /Liudev|Kokoro|ASR|ECAPA/ }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("heading", { name: en ? "Online LLM" : "在线 LLM" }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("online.png") });
    await jump(en ? /Get started/ : /开始使用/);
    await expect(
      main.getByText(
        en ? /1 speech model ready/ : /已就绪 1 个朗读模型/,
      ),
    ).toBeVisible();
  });
}

test("high-tier devices recommend expressive primary plus lighter alternative", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 760 });
  await page.goto("/?fixture=desktop&empty=1&tier=ultra&secondPresetModel=1&unready");
  const nav = page.getByRole("navigation", { name: "引导步骤" });
  await expect(page.getByText(/Apple M4 Pro/)).toBeVisible();
  await nav.getByRole("button", { name: /本地模型/ }).click();
  const main = page.getByRole("main").last();
  await expect(
    main.locator('[data-slot="setup-device-summary"]'),
  ).toContainText("Apple M4 Pro");
  await expect(main.getByRole("listitem")).toHaveCount(2);
  await expect(main.getByText("推荐先准备")).toBeVisible();
  await expect(main.getByText("轻量备选")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("ultra-local.png") });
  await main
    .getByRole("listitem")
    .first()
    .getByRole("button", { name: "下载" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "准备模型资源" }),
  ).toContainText("/synthetic/cache");
  await page.getByRole("button", { name: "取消", exact: true }).click();
});

test("sidebar navigation saves the selected download source", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1");
  await page
    .locator("#setup-endpoint")
    .getByText("自定义", { exact: true })
    .click();
  const field = page.locator("#setup-custom-endpoint");
  await field.fill("invalid");
  const local = page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /本地模型/ });
  await local.click();
  await expect(
    page.getByText("请输入有效的 HTTP/HTTPS 镜像地址。"),
  ).toBeVisible();
  await field.fill("https://example.org");
  await local.click();
  await expect(page.getByRole("heading", { name: "本地模型" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some(
        (call) =>
          call.command === "update_engine_settings" &&
          call.args.settings.download_endpoint === "https://example.org",
      ),
    ),
  ).toBe(true);
});

test("disk blocker guides user back to cache directory settings", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1&recommendationDiskBlock=1");
  const nav = page.getByRole("navigation", { name: "引导步骤" });
  await nav.getByRole("button", { name: /本地模型/ }).click();
  await expect(
    page.locator('[data-slot="setup-recommendation-blocked"]'),
  ).toBeVisible();
  await page.getByRole("button", { name: "更改缓存目录" }).click();
  await expect(
    page.getByRole("heading", { name: "环境检测与 Hugging Face 镜像" }),
  ).toBeVisible();
});

test("catalog failure can be retried without leaving setup", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1&modelListFailure");
  await page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /本地模型/ })
    .click();
  await expect(page.getByText("无法读取模型目录")).toBeVisible();
  await page.evaluate(() => {
    window.fixture.failModelRead = false;
  });
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("Kokoro", { exact: true })).toBeVisible();
});

test("recommendation stays stable while catalog is loading", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1&holdModelList");
  await page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /本地模型/ })
    .click();
  await page.waitForFunction(
    () => typeof window.fixture.releaseModelRead === "function",
  );
  await expect(page.getByText("正在读取模型目录…")).toBeVisible();
  await page.evaluate(() => window.fixture.releaseModelRead());
  await expect(page.getByText("Kokoro", { exact: true })).toBeVisible();
});

test("speech settings offer in-place download for missing emotion model", async ({
  page,
}) => {
  await page.goto("/settings?section=speech&fixture=desktop&emotionModel=missing");
  const prompt = page.locator('[data-slot="inline-model-prompt"]');
  await expect(prompt).toBeVisible();
  await expect(prompt).toContainText("Liudev RoBERTa");
  await prompt.getByRole("button", { name: /下载/ }).click();
  await expect(
    page.getByRole("dialog", { name: "准备模型资源" }),
  ).toContainText("/synthetic/cache");
});

test("cuda acceleration is available in onboarding preflight and speech settings, not model center", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1080, height: 760 });
  await page.goto("/?fixture=desktop&empty=1&tier=high&cuda=needs_download");
  await expect(page.getByText("NVIDIA CUDA 加速")).toBeVisible();
  await page.getByRole("button", { name: "启用 CUDA" }).click();
  await expect(page.getByText("正在准备 CUDA 运行库…")).toBeVisible();
  await expect(page.getByText("34.8%")).toBeVisible();
  await expect(page.getByRole("button", { name: "启用 CUDA" })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("setup-cuda.png") });

  await page.goto("/models?fixture=desktop&cuda=downloading");
  await expect(page.getByRole("button", { name: "Kokoro", exact: true })).toBeVisible();
  await expect(page.getByText("NVIDIA CUDA 加速")).toHaveCount(0);

  await page.goto("/settings?section=speech&fixture=desktop&cuda=downloading");
  const cudaSection = page.locator('[data-slot="settings-cuda-runtime"]');
  await expect(cudaSection).toBeVisible();
  await expect(cudaSection).toContainText("正在准备 CUDA 运行库…");
  await expect(cudaSection).toContainText("34.8%");
  await expect(cudaSection.getByRole("button", { name: "启用 CUDA" })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath("settings-cuda.png") });
});

test("CUDA polling clears a transient read error after recovery", async ({ page }) => {
  await page.goto("/settings?section=speech&fixture=desktop&cuda=downloading");
  const section = page.locator('[data-slot="settings-cuda-runtime"]');
  await expect(section).toContainText("34.8%");
  const reads = () =>
    page.evaluate(() => window.fixture.calls.filter((call) => call.command === "cuda_runtime_status").length);
  await page.evaluate(() => { window.fixture.cudaStatus = "read_error"; });
  const before = await reads();
  await expect.poll(reads).toBeGreaterThan(before);
  await page.evaluate(() => { window.fixture.cudaStatus = { kind: "ready", enabled: true }; });
  await expect(section).toContainText("新的 Kokoro 章节生成任务将使用 CUDA");
});
