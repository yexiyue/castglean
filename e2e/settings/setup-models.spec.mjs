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

test("CUDA onboarding opens NVIDIA and rechecks the system installation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 680 });
  await page.goto("/?fixture=desktop&empty=1&tier=high&cuda=runtime_missing");
  await expect(page.getByText("NVIDIA CUDA 加速")).toBeVisible();
  await page.getByRole("button", { name: "下载 CUDA Toolkit" }).click();
  expect(
    await page.evaluate(
      () =>
        window.fixture.calls
          .filter((c) => c.command === "plugin:opener|open_url")
          .at(-1)?.args.url,
    ),
  ).toBe("https://developer.nvidia.com/cuda-13-0-2-download-archive");
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "cuda_runtime_enable"),
    ),
  ).toBe(false);
  await page.screenshot({ path: test.info().outputPath("setup-cuda.png") });
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: false,
      cudnn: "ready",
    };
  });
  await page.getByRole("button", { name: "重新检测", exact: true }).click();
  await page.getByRole("button", { name: "启用 CUDA" }).click();
  await expect(
    page.getByText("新章节将为支持的语音模型使用 CUDA。"),
  ).toBeVisible();
  await page.getByRole("button", { name: "切换到 CPU" }).click();
  await expect(page.getByRole("button", { name: "启用 CUDA" })).toBeVisible();
  await page.goto("/models?fixture=desktop&cuda=ready");
  await expect(
    page.getByRole("button", { name: "Kokoro", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("NVIDIA CUDA 加速")).toHaveCount(0);
});

test("CUDA settings distinguish architecture, driver and detection errors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 940, height: 680 });
  const section = page.locator('[data-slot="settings-cuda-runtime"]');
  await page.goto(
    "/settings?section=speech&fixture=desktop&theme=dark&locale=en&cuda=unsupported_gpu",
  );
  await expect(section).toContainText("GPU architecture");
  await expect(section.getByRole("button")).toHaveCount(1);
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("settings-cuda.png") });
  await page.evaluate(() => {
    window.fixture.cudaStatus = { kind: "driver_too_old" };
  });
  await section.getByRole("button", { name: "Check again" }).click();
  await section.getByRole("button", { name: "Update driver" }).click();
  expect(
    await page.evaluate(
      () =>
        window.fixture.calls
          .filter((c) => c.command === "plugin:opener|open_url")
          .at(-1)?.args.url,
    ),
  ).toBe("https://www.nvidia.com/Download/index.aspx");
  await page.evaluate(() => {
    window.fixture.cudaStatus = "read_error";
  });
  await section.getByRole("button", { name: "Check again" }).click();
  await expect(section).toContainText("Something went wrong");
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: true,
      cudnn: "ready",
    };
  });
  await section.getByRole("button", { name: "Check again" }).click();
  await expect(section).toContainText("New chapters will use CUDA");
});

test("cuDNN is optional and can be rechecked without disabling CUDA", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 680 });
  await page.goto(
    "/settings?section=speech&fixture=desktop&cuda=ready_disabled",
  );
  const section = page.locator('[data-slot="settings-cuda-runtime"]');
  await expect(
    section.getByRole("button", { name: "启用 CUDA" }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: false,
      cudnn: "missing",
    };
  });
  await section.getByRole("button", { name: "启用 CUDA" }).click();
  await expect(section).toContainText("IndexTTS 暂用 CPU");
  await section.getByRole("button", { name: "下载 cuDNN" }).click();
  expect(
    await page.evaluate(
      () =>
        window.fixture.calls
          .filter((c) => c.command === "plugin:opener|open_url")
          .at(-1)?.args.url,
    ),
  ).toBe("https://developer.nvidia.com/cudnn-downloads");
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("settings-cudnn.png") });
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: true,
      cudnn: "failed",
    };
  });
  await section.getByRole("button", { name: "重新检测" }).click();
  await expect(section).toContainText("cuDNN 自检失败");
  await expect(section.getByRole("button", { name: "下载 cuDNN" })).toHaveCount(
    0,
  );
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: true,
      cudnn: "ready",
    };
  });
  await section.getByRole("button", { name: "重新检测" }).click();
  await expect(section).not.toContainText("暂用 CPU");
  await expect(
    section.getByRole("button", { name: "切换到 CPU" }),
  ).toBeVisible();
});
