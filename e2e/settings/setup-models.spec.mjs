import { expect, test } from "@playwright/test";

for (const en of [false, true]) {
  test(`onboarding pairs device recommendations with optional resources (${en ? "en" : "zh"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      en ? { width: 730, height: 600 } : { width: 1080, height: 760 },
    );
    await page.goto(
      "/?fixture=desktop&empty=1&tier=standard&emotionModel=missing&asrMissing&ecapa&traits&dialogueModel&prosodyModel" +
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
    for (const name of ["Bandit v2", "SenseVoiceSmall INT8", "ECAPA-TDNN", "AISHELL-3", "Liudev RoBERTa", "WeTTS Baker"]) {
      await expect(main.getByText(name, { exact: true })).toBeVisible();
    }
    for (const hidden of [/Qwen3-ASR/, "Speaker Age", "Speaker Gender", "Qwen Voice Design"]) {
      await expect(main.getByText(hidden, { exact: true })).toHaveCount(0);
    }
    await expect(main.getByRole("listitem")).toHaveCount(7);
    await expect(main.getByText("240 MB")).toBeVisible();
    await expect(main.getByText("431 MB")).toBeVisible();
    await expect(main.getByRole("region", { name: en ? "Voice comparison" : "声线比对" }).getByRole("listitem")).toHaveCount(2);
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath("local.png") });
    await main.getByText("WeTTS Baker").scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("tools.png") });
    expect(
      await page.evaluate(() =>
        window.fixture.calls.some((c) => c.command === "voice_studio_snapshot"),
      ),
    ).toBe(false);
    await jump(en ? /Online LLM/ : /在线 LLM/);
    await expect(
      main.getByRole("listitem").filter({ hasText: /Liudev|Kokoro|ASR|SenseVoice|ECAPA/ }),
    ).toHaveCount(0);
    await expect(
      main.getByRole("heading", { name: en ? "Online LLM" : "在线 LLM" }),
    ).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("online.png") });
    await jump(en ? /Get started/ : /开始使用/);
    await expect(main.getByText(/2 \/ 6/)).toBeVisible();
    expect(await page.evaluate(() => window.fixture.calls.filter(
      (c) => ["model_preparation_plan", "prepare_model"].includes(c.command),
    ))).toEqual([]);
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
  const group = page.getByRole("radiogroup", { name: "Hugging Face 端点" });
  await expect(group.getByRole("radio", { name: /社区镜像/ })).toBeChecked({ timeout: 15000 });
  await expect(group.getByText("推荐", { exact: true })).toHaveCount(1);
  await expect(group.getByText("42 ms")).toBeVisible();
  await expect(page.getByRole("group", { name: "下载源配置" }).locator('input[type="password"]')).toHaveCount(0);
  await group.getByRole("radio", { name: /自定义镜像/ }).click();
  const field = page.locator("#setup-custom-endpoint");
  await field.fill("invalid");
  const local = page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /本地模型/ });
  await local.click();
  await expect(
    page.getByText("请输入有效的 HTTP/HTTPS 镜像地址。"),
  ).toBeVisible();
  await field.fill("https://mirror.invalid");
  await field.fill("https://example.org");
  await field.press("ArrowLeft");
  await expect(group.getByRole("radio", { name: /自定义镜像/ })).toBeChecked();
  await expect(page.getByText("86 ms")).toBeVisible();
  await expect(field).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("custom.png") });
  expect(await page.evaluate(() => window.fixture.calls
    .filter(call => call.command === "setup_probe_endpoint")
    .map(call => call.args.endpoint))).toEqual(["https://example.org"]);
  await local.click();
  await expect(page.getByRole("heading", { name: "本地模型" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some(
        (call) =>
          call.command === "update_engine_settings" &&
          call.args.settings.download_token.kind === "keep" &&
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

test("optional downloads require confirmation and do not make speech ready", async ({ page }) => {
  await page.goto("/?fixture=desktop&empty&dialogueModel&emotionModel=missing&sharedDesign&unready");
  const jump = (name) => page.getByRole("navigation", { name: "引导步骤" }).getByRole("button", { name }).click();
  const item = (text) => page.getByRole("listitem").filter({ hasText: text });
  const action = (text, name) => item(text).getByRole("button", { name, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "准备模型资源" });
  const start = () => dialog.getByRole("button", { name: "开始准备" }).click();
  await jump(/本地模型/);
  await action("Bandit v2", "下载");
  for (const text of ["fixture/bandit", "CC BY-SA 4.0", "9 MB"]) await expect(dialog).toContainText(text);
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  expect(await page.evaluate(() => window.fixture.calls.some(c => c.command === "prepare_model"))).toBe(false);
  await action("Bandit v2", "下载");
  await start();
  await expect(item("Bandit v2")).toContainText("已就绪");
  await action("情绪分析", "下载");
  await start();
  await expect(item("情绪分析")).toContainText("下载中");
  await jump(/开始使用/);
  await expect(page.getByText(/尚未下载朗读模型/)).toBeVisible();
  await expect(page.getByText(/辅助资源已就绪 1 \/ 2 项/)).toBeVisible();
  await jump(/本地模型/);
  await action("情绪分析", "暂停");
  await expect(item("情绪分析")).toContainText("已暂停");
  await action("情绪分析", "继续下载");
  await expect(dialog).toContainText("500 B");
  await start();
  await expect(item("情绪分析")).toContainText("已就绪");
  await jump(/开始使用/);
  await expect(page.getByText(/辅助资源已就绪 2 \/ 2 项/)).toBeVisible();
  await expect(page.getByText(/尚未下载朗读模型/)).toBeVisible();
});

test("unavailable sources leave the wizard unselected and an empty custom source cannot save", async ({ page }) => {
  await page.goto("/?fixture=desktop&empty&offlineSources&internalForced");
  await expect(page.getByText(/当前没有可用的下载源/)).toBeVisible();
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  await expect(page.locator("#setup-telemetry-internal")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "初始设置向导" }).getByText(/TALETWILL_ANALYTICS_INTERNAL/)).toHaveCount(0);
  await page.getByRole("radio", { name: /自定义镜像/ }).click();
  await page.getByRole("button", { name: "下一步" }).click();
  await expect(page.getByText("请输入有效的 HTTP/HTTPS 镜像地址。")).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.some(call =>
    ["update_engine_settings", "setup_probe_endpoint"].includes(call.command)))).toBe(false);
});

test("rate-limited sources are distinguished from usable sources in a narrow window", async ({ page }) => {
  await page.setViewportSize({ width: 730, height: 600 });
  await page.goto("/?fixture=desktop&empty&locale=en&theme=dark&throttledMirror");
  await expect(page.locator("#setup-endpoint-official")).toBeChecked();
  await expect(page.getByRole("radio", { name: /Community mirror.*Rate limited 42 ms/ })).toBeVisible();
  const group = page.getByRole("radiogroup");
  await group.scrollIntoViewIfNeeded();
  expect(await group.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath("sources.png") });
});

test("forced internal marking overrides an already enabled preference", async ({ page }) => {
  await page.goto("/settings?section=general&fixture=desktop&onboardingCompleted&internalInstall&internalForced");
  const toggle = page.locator("#settings-telemetry-internal");
  await expect(toggle).toBeChecked();
  await expect(toggle).toBeDisabled();
  await expect(page.getByText(/TALETWILL_ANALYTICS_INTERNAL/)).toBeVisible();
  await toggle.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("forced.png") });
});

test("internal marking can change independently of analytics", async ({ page }) => {
  await page.goto("/settings?section=general&fixture=desktop&onboardingCompleted&analyticsOff&locale=en&theme=dark");
  const toggle = page.getByRole("switch", { name: "Mark as internal test installation" });
  await toggle.click();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator("#settings-telemetry-analytics")).not.toBeChecked();
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command.startsWith("app_state_set_")).map(c => c.command))).toEqual([
    "app_state_set_internal_install", "app_state_set_internal_install",
  ]);
});
