import { expect, test } from "@playwright/test";

const url =
  "/project/fixture-project?fixture=desktop&analysis=1&audio=1&holdListening=1&listenDownload=1&deferNarratorDownload=1";
const calls = (page, name) =>
  page.evaluate(
    (command) =>
      window.fixture.calls.filter((row) => row.command === command).length,
    name,
  );

for (const english of [false, true]) {
  test(`multi-role download respects the original listen intent (${english ? "English, dark" : "Chinese, light"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 960, height: 640 });
    await page.addInitScript(() => {
      sessionStorage.setItem(
        "fixture-book-audio-fixture-project",
        JSON.stringify({
          autoStyle: true,
          mode: "multi_role",
          device: null,
          modeConfigured: true,
        }),
      );
    });
    await page.goto(url + (english ? "&locale=en&theme=dark" : ""));
    const bar = page.locator('[data-slot="chapter-playback-bar"]');
    await bar
      .getByRole("button", {
        name: english ? /Prepare voices.*Kokoro/ : /准备音色.*Kokoro/,
      })
      .click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Kokoro");
    expect(await calls(page, "prepare_model")).toBe(0);
    expect(await calls(page, "listening_batch_start")).toBe(0);
    await dialog
      .getByRole("button", { name: english ? /Download and/ : /下载并开始听/ })
      .click();
    const cancel = bar.getByRole("button", {
      name: english ? /Cancel/ : "取消开听",
    });
    await expect(cancel).toBeVisible();
    const transport = await bar
      .locator("[data-transport-primary]")
      .boundingBox();
    const analyze = await bar
      .getByRole("button", {
        name: english ? "Analyze while downloading" : "同时分析本章",
      })
      .boundingBox();
    expect(analyze.x).toBeGreaterThan(transport.x + transport.width);
    if (english) await cancel.click();
    await page.evaluate(() => window.fixture.setNarratorResource("Ready"));
    await expect(cancel).toHaveCount(0);
    if (english)
      await expect(
        bar.locator('[data-action="chapter-audio-primary"]'),
      ).toBeEnabled();
    await expect
      .poll(() => calls(page, "listening_batch_start"))
      .toBe(english ? 0 : 1);
    expect(await calls(page, "prepare_model")).toBe(1);
    expect(await calls(page, "agent_start")).toBe(0);
  });
}

async function openMultiRole(page, query = "") {
  await page.addInitScript(() => {
    sessionStorage.setItem(
      "fixture-book-audio-fixture-project",
      JSON.stringify({
        autoStyle: true,
        mode: "multi_role",
        device: null,
        modeConfigured: true,
      }),
    );
  });
  await page.goto(
    "/project/fixture-project?fixture=desktop&analysis=1&audio=1&holdListening=1" +
      query,
  );
  return page.locator('[data-slot="chapter-playback-bar"]');
}

test("a transient failure resumes the same analysis batch, and permission errors open connection settings", async ({
  page,
}) => {
  const bar = await openMultiRole(page);
  await bar.getByRole("button", { name: "分析角色并播放" }).click();
  await expect.poll(() => calls(page, "listening_batch_start")).toBe(1);
  await page.evaluate(() =>
    window.fixture.checkpointListening("failed", "analysis_rate_limited"),
  );
  await expect(bar).toContainText("服务限流");
  await expect(bar.getByRole("button", { name: "服务连接" })).toHaveCount(0);
  await bar.getByRole("button", { name: "重试收听" }).click();
  await expect.poll(() => calls(page, "listening_batch_resume")).toBe(1);
  expect(await calls(page, "listening_batch_start")).toBe(1);
  await page.evaluate(() =>
    window.fixture.checkpointListening("failed", "analysis_permission_denied"),
  );
  await expect(bar).toContainText("无权使用");
  await bar.getByRole("button", { name: "服务连接" }).click();
  await expect(page.getByRole("heading", { name: "服务连接" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: /^合成测试 默认/ }),
  ).toBeVisible();
});

test("single voice is an explicit escape from missing analysis credentials", async ({
  page,
}) => {
  const bar = await openMultiRole(page, "&no-default=1");
  await bar.getByRole("button", { name: "切换单音色" }).click();
  await bar.getByRole("button", { name: "开始听", exact: true }).click();
  await expect.poll(() => calls(page, "chapter_audio_start")).toBe(1);
  expect(await calls(page, "agent_start")).toBe(0);
  expect(await calls(page, "listening_batch_start")).toBe(0);
});

test("parallel analysis is opt-in and playback waits for the model", async ({
  page,
}) => {
  const bar = await openMultiRole(
    page,
    "&listenDownload=1&deferNarratorDownload=1",
  );
  await bar.getByRole("button", { name: /准备音色.*Kokoro/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "下载并开始听" })
    .click();
  expect(await calls(page, "agent_start")).toBe(0);
  await bar.getByRole("button", { name: "同时分析本章" }).click();
  await expect.poll(() => calls(page, "agent_start")).toBe(1);
  await expect(page.locator("[data-analysis-review-card]")).toBeVisible();
  expect(await calls(page, "listening_batch_start")).toBe(0);
  await page.evaluate(() => window.fixture.setNarratorResource("Ready"));
  await expect.poll(() => calls(page, "listening_batch_start")).toBe(1);
  expect(await calls(page, "agent_start")).toBe(1);
});

test("failed parallel analysis releases autoplay without asking for a second model download", async ({
  page,
}) => {
  const bar = await openMultiRole(
    page,
    "&listenDownload=1&deferNarratorDownload=1",
  );
  await bar.getByRole("button", { name: /准备音色.*Kokoro/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "下载并开始听" })
    .click();
  await page.evaluate(() => {
    window.fixture.failAiStart = true;
  });
  await bar.getByRole("button", { name: "同时分析本章" }).click();
  await expect.poll(() => calls(page, "agent_start")).toBe(1);
  await expect(bar.getByRole("button", { name: "取消开听" })).toHaveCount(0);
  await page.evaluate(() => window.fixture.setNarratorResource("Ready"));
  await expect(page.getByRole("button", { name: "核对原请求" })).toBeVisible();
  await expect(bar.getByRole("button", { name: "切换单音色" })).toBeEnabled();
  await expect(bar.getByRole("button", { name: /准备音色/ })).toHaveCount(0);
  expect(await calls(page, "agent_start")).toBe(1);
  expect(await calls(page, "prepare_model")).toBe(1);
  expect(await calls(page, "listening_batch_start")).toBe(0);
});

test("switching the chapter while downloading cancels the original autoplay", async ({
  page,
}) => {
  const bar = await openMultiRole(
    page,
    "&listenDownload=1&deferNarratorDownload=1",
  );
  await bar.getByRole("button", { name: /准备音色.*Kokoro/ }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "下载并开始听" })
    .click();
  await expect(bar.getByRole("button", { name: "取消开听" })).toBeVisible();
  await page.getByRole("treeitem", { name: /第2章/ }).click();
  await expect(page.getByRole("heading", { name: /第2章/ })).toBeVisible();
  await expect(bar.getByRole("button", { name: "取消开听" })).toHaveCount(0);
  await page.evaluate(() => window.fixture.setNarratorResource("Ready"));
  await expect(
    bar.getByRole("button", { name: "分析角色并播放" }),
  ).toBeEnabled();
  expect(await calls(page, "listening_batch_start")).toBe(0);
  expect(await calls(page, "agent_start")).toBe(0);
});
