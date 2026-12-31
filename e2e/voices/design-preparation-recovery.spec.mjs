import { expect, test } from "@playwright/test";

test("design preparation uses the shared plan and download controls", async ({
  page,
}) => {
  await page.goto("/voices/design?fixture=desktop&unready=1");
  await page.getByLabel("音色名称").fill("准备时保留的草稿");
  await page.getByLabel("声音描述").fill("清晰的声音");
  await page.getByRole("button", { name: "Qwen Voice Design" }).click();
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("准备模型");
  const plan = page.getByRole("dialog", { name: "准备模型资源" });
  await expect(plan).toContainText("/synthetic/cache");
  await click("开始准备");
  await click("暂停下载");
  await click("取消下载");
  await click("准备模型");
  await click("开始准备");
  await click("暂停下载");
  await click("继续下载");
  await expect(plan).toContainText("750 B");
  await click("开始准备");
  await expect(
    page.getByRole("button", { name: "生成音色候选" }),
  ).toBeEnabled();
  await expect(page.getByLabel("音色名称")).toHaveValue("准备时保留的草稿");
  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter((c) => c.command === "start_voice_job")).toHaveLength(0);
  expect(
    calls.filter((c) => c.command === "prepare_model").map((c) => c.args),
  ).toEqual(
    ["design-plan", "design-plan", "design-resume"].map((fingerprint) => ({
      backend: "design",
      model: "qwen-design",
      fingerprint,
    })),
  );
});

test("design details follow live model events without loading Studio", async ({
  page,
}) => {
  await page.goto("/models?fixture=desktop&unready=1");
  await page.getByRole("tab", { name: "音色设计" }).click();
  await page.getByRole("button", { name: "Qwen Voice Design" }).click();
  const dialog = page.getByRole("dialog", { name: "Qwen Voice Design" });
  await expect(dialog.getByRole("button", { name: "准备模型" })).toBeVisible();
  await page.evaluate(() =>
    window.fixture.modelChannel.onmessage({
      type: "update",
      update: {
        backend: "design",
        model: "qwen-design",
        task_id: 9,
        sequence: 1,
        state: { Partial: { ready: 1, total: 2, missing_bytes: 333 } },
      },
    }),
  );
  await expect(dialog).toContainText("333 B");
  await expect(dialog.getByRole("button", { name: "继续准备" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "voice_studio_snapshot"),
    ),
  ).toBe(false);
});

for (const fromDesign of [true, false]) {
  test(`shared transfer started from ${fromDesign ? "design" : "speech"} follows both capability rows`, async ({
    page,
  }) => {
    // 首次设置只推荐朗读模型。在模型中心交叉操作共用资源的两个入口。
    await page.goto("/models?fixture=desktop&empty&sharedDesign&unready");
    const button = (name) => page.getByRole("button", { name, exact: true });
    const open = async (design) => {
      await page.getByRole("tab", { name: design ? "音色设计" : "语音合成" }).click();
      await button(design ? "Qwen Voice Design" : "Kokoro").click();
    };
    const dialog = page.getByRole("dialog");
    await open(fromDesign);
    await button("准备模型").click();
    await button("开始准备").click();
    await expect(dialog).toContainText("下载中");
    await button("关闭").click();
    await open(!fromDesign);
    await button("暂停下载").click();
    await expect(dialog).toContainText("已暂停");
    await button("关闭").click();
    await open(fromDesign);
    await button("继续下载").click();
    await button("开始准备").click();
    await expect(dialog).toContainText("已就绪");
    await button("关闭").click();
    await open(!fromDesign);
    await expect(dialog).toContainText("已就绪");
    await button("关闭").click();
    await page.getByRole("link", { name: "工程首页" }).click();
    const nav = page.getByRole("navigation", { name: "引导步骤" });
    await nav.getByRole("button", { name: /开始使用/ }).click();
    await expect(page.getByText("已就绪 1 个朗读模型")).toBeVisible();
    const transfers = await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => ["prepare_model", "pause_prepare"].includes(c.command))
        .map((c) => c.args.backend),
    );
    expect(transfers).toEqual(
      fromDesign
        ? ["design", "kokoro", "design"]
        : ["kokoro", "design", "kokoro"],
    );
  });
}

test("design failure requests a new plan and fingerprint before retry", async ({
  page,
}) => {
  await page.goto(
    "/models?fixture=desktop&model=design%2Fqwen-design&unready&designNetworkFailure",
  );
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("准备模型");
  await click("开始准备");
  await expect(page.getByText("无法连接下载源")).toBeVisible();
  await click("重试准备");
  await expect(
    page.getByRole("dialog", { name: "准备模型资源" }),
  ).toContainText("625 B");
  await click("开始准备");
  await expect(
    page.getByRole("dialog", { name: "Qwen Voice Design" }),
  ).toContainText("已就绪");
  expect(
    await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "prepare_model")
        .map((c) => c.args.fingerprint),
    ),
  ).toEqual(["design-plan", "design-retry"]);
});

test("cache change replaces both rows and ignores late design messages", async ({
  page,
}) => {
  await page.goto("/models?fixture=desktop&storageFixture=1&sharedDesign");
  const tab = (name) => page.getByRole("tab", { name, exact: true }).click();
  const click = (name) =>
    page.getByRole("button", { name, exact: true }).click();
  await tab("音色设计");
  await expect(page.locator("tbody")).toContainText("已就绪");
  await page.evaluate(() => {
    window.oldChannel = window.fixture.modelChannel;
  });
  await click("存储管理");
  await click("选择模型缓存目录");
  await click("保存设置");
  await expect(page.getByText("已保存，对后续任务生效。")).toBeVisible();
  const change = await page.evaluate(() =>
    window.fixture.calls.find(c => c.command === "update_engine_settings").args.settings,
  );
  expect(change.download_strategy).toEqual({kind:"auto"});
  await click("退出设置");
  await tab("音色设计");
  await expect(page.locator("tbody")).toContainText("未下载");
  await page.evaluate(() =>
    window.oldChannel.onmessage({
      type: "update",
      update: {
        backend: "design",
        model: "qwen-design",
        task_id: 100,
        sequence: 100,
        state: "Ready",
      },
    }),
  );
  await click("Qwen Voice Design");
  await expect(
    page.getByRole("dialog", { name: "Qwen Voice Design" }),
  ).toContainText("4 kB");
  await page.keyboard.press("Escape");
  await tab("语音合成");
  await expect(page.locator("tbody")).toContainText("未下载");
});
