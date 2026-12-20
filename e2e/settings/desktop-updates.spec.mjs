import { expect, test } from "@playwright/test";

test("update download progress only reports a fraction after the total is known", async ({ page }) => {
  await page.goto("/settings?section=about&fixture=desktop&updateFixture=1");
  await expect(page.getByRole("button", { name: "下载更新" })).toBeVisible();
  const progress = page.getByRole("progressbar", { name: "更新下载进度" });
  const report = (total) => page.evaluate(async (total) => {
    const { commands, events } = await import("/src/lib/bindings.ts");
    const { offer } = await commands.desktopUpdateStatus();
    await events.desktopUpdateChanged.emit({ status: "downloading", offer, received: 512, total });
  }, total);
  await report(null);
  await expect(progress).toBeVisible();
  await expect(progress).not.toHaveAttribute("aria-valuenow");
  await expect(progress).toHaveAttribute("aria-valuetext", "进行中");
  const ratio = () => progress.locator("[data-slot=progress-indicator]").evaluate((el) => el.offsetWidth / el.parentElement.offsetWidth);
  await expect.poll(ratio).toBeCloseTo(1 / 3, 2);
  await report(2048);
  await expect(progress).toHaveAttribute("aria-valuenow", "512");
  await expect(progress).toHaveAttribute("aria-valuemax", "2048");
  await expect(progress).toHaveAttribute("aria-valuetext", "25%");
  await expect.poll(ratio).toBeCloseTo(0.25, 2);
  await report(null);
  await expect(progress).not.toHaveAttribute("aria-valuenow");
  await expect.poll(ratio).toBeCloseTo(1 / 3, 2);
});

test("a downloaded desktop update waits for active tasks before installation", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/settings?section=about&fixture=desktop&updateFixture=1&theme=dark");
  await expect(page.getByText("可用版本 0.1.1")).toBeVisible();
  await page.getByRole("button", { name: "下载更新" }).click();
  const install = page.getByRole("button", { name: "安装并重启" });
  await expect(install).toBeVisible();
  await page.evaluate(() => { window.fixture.updateActiveTasks = 1; });

  await install.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("后台任务尚未结束，请稍后安装更新。")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "放弃未保存的改动并安装" })).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(0);
  await dialog.getByRole("button", { name: "继续使用" }).click();

  await page.evaluate(() => { window.fixture.updateActiveTasks = 0; });
  await install.click();
  await expect.poll(() => page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(1);
});
