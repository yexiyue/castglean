import { expect, test } from "@playwright/test";

const check = (page, checked, total = 11) =>
  page.evaluate(
    (message) => window.fixture.modelChannel.onmessage(message),
    { type: "inventory", checked, total },
  );

async function open(page, route) {
  await page.goto(route + "&fixture=desktop&holdModelList=1");
  await page.waitForFunction(() => !!window.fixture?.releaseModelRead);
  return page.locator('[data-slot="model-inventory"]');
}

test("one local inventory follows the reader between models and voices", async ({ page }) => {
  const meter = await open(page, "/models?theme=dark");
  const bar = meter.getByRole("progressbar");
  await check(page, 0);
  await expect(bar).toHaveAttribute("aria-valuenow", "0");
  await check(page, 3);
  await expect(bar).toHaveAttribute("aria-valuenow", "3");
  await expect(bar).toHaveAttribute("aria-valuemax", "11");
  await expect(meter).toContainText("3/11");
  await expect(meter).not.toContainText(/%|下载|已就绪/);
  await page.getByRole("navigation", { name: "应用导航" }).getByRole("link", { name: "音色中心" }).click();
  await expect(page).toHaveURL(/\/voices/);
  await check(page, 8);
  await expect(bar).toHaveAttribute("aria-valuenow", "8");
  await expect(page.getByRole("button", { name: /^打开音色「Heart」/ })).toHaveCount(0);
  await check(page, 11);
  await expect(meter).toHaveCount(0);
  await expect(page.locator('[data-slot="list-toolbar"]').getByRole("status").filter({ hasText: "正在读取预置音色…" })).toBeVisible();
  await expect(page.locator('[data-slot="list-results"]').first()).toHaveAttribute("aria-busy", "true");
  await page.evaluate(() => window.fixture.releaseModelRead());
  await expect(page.getByRole("button", { name: /^打开音色「Heart」/ })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter(
    call => call.command === "subscribe_model_resources",
  ).length)).toBe(1);
});

test("an interrupted scan can retry and ignores the old channel", async ({ page }) => {
  await page.setViewportSize({ width: 620, height: 640 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const meter = await open(page, "/models?locale=zh");
  await check(page, 2);
  await expect(meter).toBeVisible();
  await page.evaluate(() => {
    window.oldScan = window.fixture.modelChannel;
    window.fixture.releaseModelRead(true);
  });
  await expect(meter).toHaveCount(0);
  await page.getByRole("button", { name: "重试读取" }).click();
  await expect(page.getByRole("button", { name: "Kokoro", exact: true })).toBeVisible();
  await page.evaluate(() => window.oldScan.onmessage({ type: "inventory", checked: 5, total: 11 }));
  await check(page, 6);
  await page.waitForTimeout(520);
  await expect(meter).toHaveCount(0);
});

test("reading settings switch from unknown to measured checks in English", async ({ page }) => {
  const meter = await open(page, "/settings?locale=en&section=speech&speechCandidates=1");
  await expect(meter).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Loading narration models…" }).first()).toBeVisible();
  await check(page, 4);
  await expect(meter.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "4");
  await expect(meter).toContainText("4/11");
  await page.evaluate(() => window.fixture.releaseModelRead());
  await expect(meter).toHaveCount(0);
});

test("a short check finishes without briefly showing a progress bar", async ({ page }) => {
  const meter = await open(page, "/voices?locale=zh");
  await page.evaluate(() => {
    const { modelChannel, releaseModelRead } = window.fixture;
    modelChannel.onmessage({ type: "inventory", checked: 0, total: 1 });
    modelChannel.onmessage({ type: "inventory", checked: 1, total: 1 });
    releaseModelRead();
  });
  await expect(page.getByRole("button", { name: /^打开音色「Heart」/ })).toBeVisible();
  await expect(meter).toHaveCount(0);
});

for (const route of ["models", "voices"]) {
  test(`a narrow ${route} refresh keeps the list and puts the count in the toolbar`, async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 680 });
    await page.goto(`/${route}?fixture=desktop&locale=en&theme=dark`);
    // The route loads the desktop host asynchronously after the HTML document.
    await page.waitForFunction(() => !!window.fixture?.modelChannel);
    const list = page.locator('[data-slot="list-results"]').first();
    const row = list.getByText(route === "models" ? "Kokoro" : "Heart", { exact: true }).first();
    await expect(row).toBeVisible();
    await page.evaluate(() => {
      window.fixture.delayNextModelRead = true;
      window.fixture.modelChannel.onmessage({
        type: "update", update: { backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1, state: "Ready" },
      });
    });
    await page.waitForFunction(() => !!window.fixture.releaseModelRead);
    await check(page, 10);
    const toolbar = page.locator('[data-slot="list-toolbar"]');
    await expect(toolbar.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "10");
    await expect(toolbar).toContainText("10/11");
    expect(await toolbar.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await expect(row).toBeVisible();
    await expect(list).not.toHaveAttribute("inert", "");
    await expect(toolbar.locator('[data-slot="model-inventory"]')).toBeVisible();
    await page.evaluate(() => window.fixture.releaseModelRead());
    await expect(toolbar.getByRole("progressbar")).toHaveCount(0);
  });
}

test("a cache change cannot reuse an old inventory count or its delayed snapshot", async ({ page }) => {
  const meter = await open(page, "/models?locale=zh");
  await check(page, 4);
  await expect(meter).toContainText("4/11");
  await page.evaluate(async () => {
    const { invalidateModelCache } = await import("/src/hooks/use-model-resources.ts");
    const { modelChannel, releaseModelRead } = window.fixture;
    window.fixture.delayNextModelRead = true;
    invalidateModelCache();
    modelChannel.onmessage({ type: "inventory", checked: 10, total: 11 });
    releaseModelRead();
  });
  await expect(meter).toHaveCount(0);
  await expect(page.locator('[data-slot="list-toolbar"]').getByRole("status").filter({ hasText: "正在读取模型目录…" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Kokoro", exact: true })).toHaveCount(0);
  await check(page, 1, 6);
  await expect(meter).toContainText("1/6");
  await page.evaluate(() => window.fixture.releaseModelRead());
  await expect(meter).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Kokoro", exact: true })).toBeVisible();
});

test("preset inspector shows a single live model progress indicator", async ({ page }) => {
  await page.goto("/voices?fixture=desktop");
  await page.getByRole("button", { name: /^打开音色「Heart」/ }).click();
  const inspector = page.locator('[data-slot="voice-inspector"]');
  await expect(inspector.locator('[data-slot="preset-source"]')).toContainText("Kokoro");
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1,
      state: { Downloading: { total_bytes: 1000, downloaded_bytes: 500, current_file: "weights",
        bytes_per_second: null, remaining_seconds: null, stalled: false } } },
  }));
  await expect(inspector.getByRole("progressbar")).toHaveCount(1);
  await expect(inspector.getByText(/50%/)).toHaveCount(1);
});

test("interrupted preparation shows one recovery prompt without invented progress", async ({ page }) => {
  await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro");
  const dialog = page.getByRole("dialog", { name: "Kokoro" });
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1,
      state: { Interrupted: { phase: "Verifying", component: "weights" } } },
  }));
  await expect(dialog.getByText(/准备已中断/)).toHaveCount(1);
  await expect(dialog).toContainText("校验中");
  await expect(dialog.getByRole("button", { name: "继续准备" })).toBeVisible();
  await expect(dialog.getByRole("progressbar")).toHaveCount(0);
  await expect(dialog).not.toContainText("已暂停");
});
