import { expect, test } from "@playwright/test";

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`window and cache failures keep settings in place (${locale})`, async ({ page }) => {
    const en = locale === "en";
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`/settings?section=storage&fixture=desktop&platform=windows&locale=${locale}&theme=${theme}`);
    const header = page.locator('[data-slot="desktop-bar"]');
    const minimize = header.getByRole("button", { name: en ? "Minimize window" : "最小化窗口", exact: true });
    const content = page.locator('[data-slot="settings-page"]');
    const bounds = () => Promise.all([header.boundingBox(), content.boundingBox(), minimize.boundingBox()]);
    await expect(minimize).toBeVisible();
    await page.evaluate(async () => {
      const { commands } = await import("/src/lib/bindings.ts");
      let opens = 0;
      commands.openModelCache = async () => { if (++opens === 1) throw new Error("fixture failure"); };
      const invoke = window.__TAURI_INTERNALS__.invoke;
      let minimizes = 0;
      window.__TAURI_INTERNALS__.invoke = (command, ...args) => {
        if (command === "plugin:window|minimize")
          return ++minimizes === 1 ? Promise.reject("fixture failure") : Promise.resolve();
        return invoke(command, ...args);
      };
    });
    const before = await bounds();
    await minimize.click();
    const issue = header.getByRole("button", { name: en ? "Window action failed" : "窗口操作失败" });
    await expect(issue).toBeVisible();
    expect(await bounds()).toEqual(before);
    await issue.click();
    await page.getByRole("dialog").getByRole("button", { name: en ? "Minimize window" : "最小化窗口" }).click();
    await expect(issue).toBeHidden();
    await page.evaluate(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = (command, ...args) => {
        if (command === "plugin:window|minimize")
          return new Promise((_, reject) => { window.rejectMinimize = reject; });
        if (command === "plugin:window|toggle_maximize") return Promise.resolve();
        return invoke(command, ...args);
      };
    });
    await minimize.click();
    await header.getByRole("button", { name: en ? "Maximize window" : "最大化窗口", exact: true }).click();
    await page.evaluate(() => window.rejectMinimize("outdated"));
    await expect(issue).toBeHidden();
    const cache = content.getByRole("button", { name: en ? "Open cache folder" : "打开缓存目录" });
    const cacheBounds = await cache.boundingBox();
    await cache.click();
    const retry = content.getByRole("button", { name: en ? "Retry opening folder" : "重试打开目录" });
    await expect(retry).toBeVisible();
    await expect.poll(() => retry.boundingBox()).toEqual(cacheBounds);
    expect(await bounds()).toEqual(before);
    await retry.click();
    await expect(cache).toBeVisible();
  });
}

test("shelf read recovery and drag feedback keep the import target in place", async ({ page }) => {
  await page.goto("/?fixture=desktop&onboardingCompleted=1&projectListFailure=1");
  const issue = page.getByRole("main", { name: "书架" }).getByRole("alert");
  const create = page.getByRole("button", { name: "导入小说", exact: true });
  await expect(issue).toContainText("无法读取本地工程列表。");
  const bounds = await create.boundingBox();
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    commands.localProjectList = async () => [{
      id: "book", title: "公开测试书", description: "", revision: 1, sourceCount: 1, chapterCount: 2,
    }];
  });
  await issue.getByRole("button", { name: "重新读取" }).click();
  await expect(issue).toBeHidden();
  await expect(page.getByRole("link", { name: /公开测试书/ })).toBeVisible();
  // Loading a second card may increase the CSS grid row's intrinsic height.
  const readyBounds = await create.boundingBox();
  expect(readyBounds).toMatchObject({ x: bounds.x, y: bounds.y, width: bounds.width });
  await page.evaluate(() => window.fixture.fireDragEvent("enter", ["/tmp/sample.txt"]));
  await expect(page.getByText("松开以导入小说")).toBeVisible();
  expect(await create.boundingBox()).toEqual(readyBounds);
  await page.evaluate(() => window.fixture.fireDragEvent("leave", []));
  await expect(page.getByText("松开以导入小说")).toBeHidden();
});

test("shelf first read reserves a book grid and keeps import available", async ({ page }) => {
  await page.setViewportSize({ width: 520, height: 680 });
  await page.goto("/?fixture=desktop&guideLoading=1&theme=dark&locale=en");
  await expect(page.getByRole("button", { name: "Import novel", exact: true })).toBeEnabled();
  const results = page.getByRole("main", { name: "Bookshelf" }).locator('[data-slot="list-results"]');
  await expect(results).toHaveAttribute("aria-busy", "true");
  await expect(results.locator(".project-card-columns > div")).toHaveCount(4);
  await expect(results.locator('[data-app-state="empty"]')).toHaveCount(0);
  await expect(results.locator("a, button")).toHaveCount(0);
  await page.getByRole("button", { name: "Global search" }).click();
  const search = page.getByRole("dialog", { name: "Global search" });
  await search.getByRole("combobox").fill("novel");
  await expect(search.locator('[data-slot="list-results"]')).toHaveAttribute("aria-busy", "true");
  await expect(search.locator('[data-app-state="search"]')).toHaveCount(0);
});
