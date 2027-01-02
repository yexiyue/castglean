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

const editor = page => page.getByRole("region", {name:"模型下载"});
const expand = page => editor(page).getByRole("button",{name:"更改",exact:true}).click();
async function choose(page,name,label="下载策略"){
  await page.getByRole("combobox",{name:label}).click();
  await page.getByRole("option",{name,exact:true}).click();
}
const address = page => page.getByRole("textbox",{name:"下载地址"});
const writes = page => page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="update_engine_settings").map(c=>c.args.settings.download_strategy));
const probes = page => page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="probe_download_strategy").map(c=>c.args.strategy));

test("sidebar navigation validates and saves only the current custom draft",async({page})=>{
  await page.goto("/?fixture=desktop&empty=1");
  await expect(editor(page)).toContainText("本次可用 · hf-mirror.com");
  await expect(editor(page).getByRole("combobox")).toHaveCount(0);
  await expect(editor(page).locator('input[type="password"]')).toHaveCount(0);
  await expand(page);
  await expect(editor(page)).toContainText("42 ms");
  await expect(editor(page)).toContainText("180 ms");
  await choose(page,"自定义地址");
  const field=address(page);
  await expect(field).toBeFocused();
  await field.fill("invalid");
  const local=page.getByRole("navigation",{name:"引导步骤"}).getByRole("button",{name:/本地模型/});
  await expect(local).toBeDisabled();
  await expect(editor(page)).toContainText("请输入有效的");
  await field.fill("https://mirror.invalid");
  await field.fill("https://example.org");
  await expect(editor(page)).toContainText("样本已验证");
  expect((await probes(page)).filter(s=>s.kind==="custom")).toEqual([{kind:"custom",endpoint:"https://example.org"}]);
  await local.click();
  await expect(page.getByRole("heading",{name:"本地模型"})).toBeVisible();
  expect(await writes(page)).toEqual([{kind:"custom",endpoint:"https://example.org"}]);
});

test("switching preserves draft text and only saves the final fixed strategy",async({page})=>{
  await page.setViewportSize({width:800,height:640});
  await page.goto("/?fixture=desktop&empty");
  await expand(page);
  await choose(page,"自定义地址");
  await address(page).fill("https://example.org");
  await choose(page,"指定镜像");
  await choose(page,"HF Mirror Beta","镜像源");
  await expect(editor(page)).toContainText("样本未验证");
  await choose(page,"自定义地址");
  await expect(address(page)).toHaveValue("https://example.org");
  await choose(page,"仅官方");
  await expect(editor(page)).toContainText("不自动换源");
  await page.getByRole("button",{name:"保存并继续"}).click();
  await expect.poll(()=>writes(page)).toEqual([{kind:"official"}]);
});

test("automatic recommendation is transient and an explicitly selected mirror is fixed",async({page})=>{
  await page.goto("/?fixture=desktop&empty&preferNet");
  await expect(editor(page)).toContainText("本次可用 · hf-mirror.net");
  await page.screenshot({path:test.info().outputPath("automatic.png")});
  await page.getByRole("button",{name:"下一步"}).click();
  expect(await writes(page)).toEqual([]);
  const back=page.getByRole("navigation",{name:"引导步骤"}).getByRole("button",{name:/环境与下载/});
  await back.click();
  await expand(page);
  await choose(page,"指定镜像");
  await choose(page,"hf-mirror.net","镜像源");
  await expect(editor(page)).toContainText("样本已验证");
  await page.getByRole("button",{name:"保存并继续"}).click();
  await expect.poll(()=>writes(page)).toEqual([{kind:"mirror",mirror:"net"}]);
  await back.click();
  await expect(editor(page)).toContainText("hf-mirror.net");
});

test("a saved custom URL is the only address checked, including on recheck",async({page})=>{
  await page.goto("/?fixture=desktop&empty&savedAlpha&preferNet");
  await expect(editor(page)).toContainText("样本未验证");
  await editor(page).getByRole("button",{name:"重新检测"}).click();
  await expect.poll(async()=> (await probes(page)).length).toBe(2);
  expect(await probes(page)).toEqual(Array(2).fill({kind:"custom",endpoint:"https://alpha.hf-mirror.com"}));
  await expand(page);
  await expect(address(page)).toHaveValue("https://alpha.hf-mirror.com");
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
    page.getByRole("heading", { name: "环境与下载" }),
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
  const section = page.locator('[data-slot="inference-acceleration"]');
  await expect(section).toContainText("当前首选 Vulkan");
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
      window.fixture.calls.some(
        (c) =>
          c.command === "inference_acceleration" &&
          c.args.action.kind === "set",
      ),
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
  await section.getByRole("button", { name: "重新检测" }).click();
  await expect(section).toContainText("当前首选 CUDA");
  await section.getByRole("combobox").click();
  await page.getByRole("option", { name: "CPU", exact: true }).click();
  await expect(section).toContainText("当前首选 CPU");
  await page.goto("/settings?section=speech&fixture=desktop&cuda=ready");
  await expect(section.getByRole("combobox")).toContainText("CPU");
  await section.getByRole("combobox").click();
  await page.getByRole("option", { name: /自动/ }).click();
  await expect(section).toContainText("当前首选 CUDA");
  await page.goto("/models?fixture=desktop&cuda=ready");
  await expect(
    page.getByRole("button", { name: "Kokoro", exact: true }),
  ).toBeVisible();
  await expect(section).toHaveCount(0);
});

test("CUDA settings distinguish architecture, driver and detection errors", async ({
  page,
}) => {
  await page.setViewportSize({ width: 940, height: 680 });
  const section = page.locator('[data-slot="inference-acceleration"]');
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
  await expect(section).toContainText("Preferred device: CUDA");
});

test("cuDNN is optional and can be rechecked without disabling CUDA", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 680 });
  await page.goto(
    "/settings?section=speech&fixture=desktop&cuda=ready",
  );
  const section = page.locator('[data-slot="inference-acceleration"]');
  await expect(section.getByRole("combobox")).toBeVisible();
  await page.evaluate(() => {
    window.fixture.cudaStatus = {
      kind: "ready",
      enabled: false,
      cudnn: "missing",
    };
  });
  await section.getByRole("button", { name: "重新检测" }).click();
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
  await expect(section.getByRole("combobox")).toBeVisible();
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
  await expect(item("情绪分析").getByRole("progressbar")).toHaveCount(1);
  await jump(/开始使用/);
  await expect(page.getByText(/尚未下载朗读模型/)).toBeVisible();
  await expect(page.getByText(/辅助资源已就绪 1 \/ 2 项/)).toBeVisible();
  await jump(/本地模型/);
  await action("情绪分析", "暂停");
  await expect(item("情绪分析")).toContainText("已暂停");
  await expect(item("情绪分析").getByRole("progressbar")).toHaveCount(1);
  await action("情绪分析", "继续下载");
  await expect(dialog).toContainText("500 B");
  await start();
  await expect(item("情绪分析")).toContainText("已就绪");
  await jump(/开始使用/);
  await expect(page.getByText(/辅助资源已就绪 2 \/ 2 项/)).toBeVisible();
  await expect(page.getByText(/尚未下载朗读模型/)).toBeVisible();
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "kokoro", model: "kokoro", task_id: 9, sequence: 90,
      state: { Paused: { total_bytes: 1000, downloaded_bytes: 500, current_file: "weights" } } },
  }));
  await expect(page.getByText(/Kokoro · 已暂停/)).toBeVisible();
  await expect(page.getByText(/尚未下载朗读模型/)).toHaveCount(0);
});

test("offline skip discards source, directory and warnings and uses the saved summary",async({page})=>{
  await page.goto("/?fixture=desktop&empty&offlineSources&internalForced&storageFixture=1");
  await expect(editor(page)).toContainText("暂无可用来源");
  await page.screenshot({path:test.info().outputPath("offline.png")});
  await expect(page.locator("#setup-telemetry-internal")).toHaveCount(0);
  await expect(page.getByRole("region",{name:"初始设置向导"}).getByText(/TALETWILL_ANALYTICS_INTERNAL/)).toHaveCount(0);
  await page.getByRole("button",{name:"更改目录"}).click();
  await expand(page);
  await choose(page,"自定义地址");
  await expect(page.getByRole("button",{name:"保存并继续"})).toBeDisabled();
  await choose(page,"仅官方");
  await expect(editor(page)).toContainText("无法连接");
  await expect(page.getByRole("button",{name:"保存并继续"})).toBeDisabled();
  await page.getByRole("button",{name:"暂时跳过"}).click();
  const nav=page.getByRole("navigation",{name:"引导步骤"});
  await nav.getByRole("button",{name:/开始使用/}).click();
  await expect(page.getByRole("main").last()).toContainText("自动选择");
  await nav.getByRole("button",{name:/环境与下载/}).click();
  await expect(page.getByText("/synthetic/cache",{exact:true})).toBeVisible();
  await expect(editor(page)).toContainText("自动选择");
  expect(await writes(page)).toEqual([]);
});

test("narrow English setup shows rate limits and supports keyboard changes",async({page})=>{
  await page.setViewportSize({width:730,height:600});
  await page.goto("/?fixture=desktop&empty&locale=en&theme=dark&throttledMirror");
  const group=page.getByRole("region",{name:"Model downloads"});
  await expect(group).toContainText("huggingface.co");
  await group.getByRole("button",{name:"Change",exact:true}).click();
  await expect(group).toContainText("Rate limited");
  await expect(group).toContainText("42 ms");
  await group.scrollIntoViewIfNeeded();
  expect(await group.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  await page.screenshot({path:test.info().outputPath("sources.png")});
  await group.getByRole("combobox").focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(group.getByRole("combobox")).toContainText("Official only");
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

test("storage keeps the configured source and ignores late probe results", async ({ page }) => {
  await page.goto("/settings?fixture=desktop&section=storage&throttledMirror");
  const source = page.getByRole("combobox", {name:"下载策略"});
  await expect(editor(page)).toContainText("本次可用");
  await page.screenshot({path:test.info().outputPath("storage.png")});
  await editor(page).getByText("检测详情").click();
  await expect(editor(page)).toContainText("已限流");
  await choose(page,"自定义地址");
  await page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__;
    const invoke = internals.invoke;
    internals.invoke = (command, args, options) => {
      if (command === "probe_download_strategy" && args.strategy.endpoint === "https://old.example.org") {
        return new Promise(resolve => {
          window.fixture.finishOldProbe = () => resolve({
            sources:[{id: "custom", endpoint: args.strategy.endpoint, reachable: true, rateLimited: true, latencyMs: 999}], recommendedEndpoint:null,
          });
        });
      }
      return invoke(command, args, options);
    };
  });
  const field = page.getByRole("textbox", { name: "下载地址" });
  await field.fill("https://old.example.org");
  await page.waitForFunction(() => !!window.fixture.finishOldProbe);
  await field.fill("https://current.example.org");
  await expect(editor(page)).toContainText("样本未验证");
  await page.evaluate(() => window.fixture.finishOldProbe());
  await expect(editor(page)).toContainText("样本未验证");
  await page.getByRole("button", { name: "放弃修改" }).click();
  await expect(source).toContainText("自动选择");
  expect(await page.evaluate(() => window.fixture.engineWrites)).toBe(0);
});

test("opening storage after the wizard reflects the source saved by the wizard", async ({ page }) => {
  await page.goto("/?fixture=desktop&empty");
  await expand(page);
  await choose(page,"仅官方");
  await page.getByRole("button",{name:"保存并继续"}).click();
  await expect.poll(()=>writes(page)).toEqual([{kind:"official"}]);
  await page.getByRole("button",{name:"设置",exact:true}).click();
  await page.getByRole("link",{name:"存储管理"}).click();
  await expect(page.getByRole("combobox",{name:"下载策略"})).toContainText("仅官方");
  await expect(page.getByRole("button",{name:"保存设置"})).toHaveCount(0);
});

test("storage saves an automatic policy without pinning the current recommendation",async({page})=>{
  await page.setViewportSize({width:800,height:640});
  await page.goto("/settings?fixture=desktop&section=storage&savedAlpha&preferNet");
  await choose(page,"自动选择");
  await expect(editor(page)).toContainText("本次可用 · hf-mirror.net");
  await page.getByRole("button",{name:"放弃修改"}).click();
  await expect(address(page)).toHaveValue("https://alpha.hf-mirror.com");
  await choose(page,"自动选择");
  await page.getByRole("button",{name:"保存设置"}).click();
  await expect.poll(()=>writes(page)).toEqual([{kind:"auto"}]);
});
