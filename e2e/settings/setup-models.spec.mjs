import { expect, test } from "@playwright/test";

for (const en of [false, true]) {
  test(`local downloads and online connections stay separate (${en ? "en" : "zh"})`, async ({
    page,
  }) => {
    await page.setViewportSize(
      en ? { width: 730, height: 600 } : { width: 1080, height: 760 },
    );
    await page.goto(
      "/?fixture=desktop&empty=1&emotionModel=missing&asrMissing&ecapa&traits" +
        (en ? "&locale=en&theme=dark" : ""),
    );
    const nav = page.getByRole("navigation", {
      name: en ? "Setup steps" : "引导步骤",
    });
    const jump = (name) =>
      nav.getByRole("button", { name }).click({ timeout: 10000 });
    await jump(en ? /Local models/ : /本地模型/);
    const main = page.getByRole("main").last();
    for (const model of [
      "Kokoro",
      "Liudev RoBERTa",
      "Qwen3-ASR 0.6B",
      "ECAPA-TDNN",
      "Speaker Age",
    ]) {
      await expect(main.getByText(model, { exact: true })).toBeVisible();
    }
    await expect(main.getByRole("region")).toHaveCount(5);
    const design = main.getByText("Qwen Voice Design", { exact: true });
    await expect(design).toBeVisible();
    expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );
    await page.screenshot({ path: test.info().outputPath("local.png") });
    await main
      .getByRole("listitem")
      .filter({ hasText: "Liudev" })
      .getByRole("button")
      .first()
      .click();
    await expect(page.getByRole("dialog")).toContainText("/synthetic/cache");
    await page.keyboard.press("Escape");
    expect(
      await page.evaluate(() =>
        window.fixture.calls.some((c) => c.command === "voice_studio_snapshot"),
      ),
    ).toBe(false);
    await jump(en ? /Online LLM/ : /在线 LLM/);
    await expect(design).toHaveCount(0);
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
        en
          ? /Ready: 1 speech synthesis, 2 analysis, 1 voice design/
          : /语音合成 1 个，分析 2 个，音色设计 1 个/,
      ),
    ).toBeVisible();
  });
}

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

test("partial readiness and design confirmation are independent of synthesis", async ({
  page,
}) => {
  await page.goto(
    "/?fixture=desktop&empty=1&listenDownload&emotionModel=ready&unready",
  );
  const nav = page.getByRole("navigation", { name: "引导步骤" });
  await nav.getByRole("button", { name: /本地模型/ }).click();
  await page
    .getByRole("listitem")
    .filter({ hasText: "Qwen Voice Design" })
    .getByRole("button", { name: "下载" })
    .click();
  await expect(
    page.getByRole("dialog", { name: "准备模型资源" }),
  ).toContainText("/synthetic/cache");
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await nav.getByRole("button", { name: /开始使用/ }).click();
  await expect(
    page.getByText(/语音合成 0 个，分析 1 个，音色设计 0 个/),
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

test("design actions do not move under the pointer on first catalog arrival", async ({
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
  const design = page.getByText("Qwen Voice Design", { exact: true });
  await expect(design).toHaveCount(0);
  await page.evaluate(() => window.fixture.releaseModelRead());
  await expect(design).toBeVisible();
  await expect(page.getByText("Kokoro", { exact: true })).toBeVisible();
});
