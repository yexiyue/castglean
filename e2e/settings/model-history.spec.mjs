import { expect, test } from "@playwright/test";

test("closing model details keeps Back and Forward on pages", async ({ page }) => {
  await page.goto("/?fixture=desktop&onboardingCompleted");
  await page.getByRole("link", { name: "模型中心", exact: true }).click();
  const history = page.locator('[data-slot="desktop-history"]');
  const back = history.getByRole("button", { name: "返回" });
  const dialog = page.getByRole("dialog", { name: "Kokoro" });
  await page.getByRole("button", { name: "Kokoro", exact: true }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "卡片视图" }).click();
  await page.locator('[data-slot="list-card-open"][aria-label="Kokoro"]').click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await back.click();
  await expect(page).toHaveURL(url => url.pathname === "/");
  await history.getByRole("button", { name: "前进" }).click();
  await expect(page).toHaveURL(url => url.pathname === "/models" && !url.searchParams.has("model"));
  await expect(dialog).toBeHidden();
});

test("Back from preset voices restores the open model until dismissed", async ({ page }) => {
  await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro");
  const dialog = page.getByRole("dialog", { name: "Kokoro" });
  await dialog.getByRole("link", { name: "浏览预置音色" }).click({ timeout: 10000 });
  await expect(page).toHaveURL(/\/voices\?/);
  const back = page.locator('[data-slot="desktop-history"]').getByRole("button", { name: "返回" });
  await back.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(back).toBeDisabled();
});

for (const [failure, action] of [
  ["Auth", "检查下载源"],
  ["Network", "检查下载源"],
  ["RateLimited", "检查下载源"],
  ["Cache", "检查存储目录"],
]) {
  test(`model failure ${failure} opens the matching settings page`, async ({ page }) => {
    await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro");
    const dialog = page.getByRole("dialog", { name: "Kokoro" });
    await expect(dialog).toBeVisible();
    await page.evaluate(error => {
      window.fixture.modelChannel.onmessage({
        type: "update",
        update: {
          backend: "kokoro", model: "kokoro", task_id: 1, sequence: 1,
          state: { Failed: { error, missing_bytes: 0 } },
        },
      });
    }, failure);
    const link = dialog.getByRole("button", { name: action });
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(url => url.pathname === "/settings" && url.searchParams.get("section") === "storage");
    await expect(page.getByRole("combobox", { name: "下载策略" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "选择模型缓存目录" })).toBeEnabled();
    if (failure === "RateLimited") {
      await page.getByRole("combobox", { name: "下载策略" }).click();
      await page.getByRole("option", { name: "仅官方" }).click();
      await page.getByRole("button", { name: "保存设置" }).click();
      await expect(page.getByText("已保存，对后续任务生效。")).toBeVisible();
      await page.getByRole("button", { name: "退出设置", exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("button", { name: /重试/ })).toBeEnabled();
    }
  });
}
