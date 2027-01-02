import { expect, test } from "@playwright/test";

test("update download progress only reports a fraction after the total is known", async ({
  page,
}) => {
  await page.goto("/settings?section=about&fixture=desktop&updateFixture=1");
  await expect(page.getByRole("button", { name: "下载更新" })).toBeVisible();
  const progress = page.getByRole("progressbar", { name: "更新下载进度" });
  const report = (total) =>
    page.evaluate(async (total) => {
      await window.fixture.publishUpdate({ status: "downloading", received: 512, total });
    }, total);
  await report(null);
  await expect(progress).toBeVisible();
  await expect(progress).not.toHaveAttribute("aria-valuenow");
  await expect(progress).toHaveAttribute("aria-valuetext", "进行中");
  const ratio = () =>
    progress
      .locator("[data-slot=progress-indicator]")
      .evaluate((el) => el.offsetWidth / el.parentElement.offsetWidth);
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

const about = "/settings?section=about&fixture=desktop&updateFixture=1&onboardingCompleted=1";
const button = (page, name) => page.getByRole("button", { name, exact: true });
test("a busy export clears in place and never discards drafts or auto-installs", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto(about + "&theme=dark&updateBusy");
  await expect(page.getByText(/发现新版本/)).toBeVisible();
  await button(page, "下载更新").click();
  const install = button(page, "安装并重启");
  await expect(page.getByText(/正在导出音频/)).toBeVisible();
  await expect(install).toBeDisabled();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.updateActiveTasks = 0;
  });
  await expect(install).toBeEnabled();
  expect(await page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(0);
  await install.click();
  await expect.poll(() => page.evaluate(() => window.fixture.updateInstallCalls)).toBe(1);
});
test("failed install stays local and retry requires another explicit click", async ({
  page,
}) => {
  await page.goto(about);
  await button(page, "下载更新").click();
  const restart = page.getByText(/安装后将重启 TaleTwill/);
  await expect(restart).toBeVisible();
  await page.evaluate(() => {
    window.fixture.failInstall = true;
  });
  await button(page, "安装并重启").click();
  await expect(page.getByText(/安装未完成/)).toBeVisible();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(restart).toHaveCount(0);
  await button(page, "稍后").click();
  await expect(page.getByText(/安装未完成/)).toHaveCount(0);
  await button(page, "查看更新").click();
  await page.evaluate(() => {
    window.fixture.failInstall = false;
  });
  await button(page, "重试安装").click();
  await expect.poll(() => page.evaluate(() => window.fixture.updateInstallCalls)).toBe(2);
});
test("unknown initial state supports retry, postponement does not start transport", async ({
  page,
}) => {
  await page.goto(about + "&failUpdateRead");
  await expect(page.getByText(/无法读取更新状态/)).toBeVisible();
  await page.evaluate(() => {
    window.fixture.failStatus = false;
  });
  await button(page, "重新读取").click();
  await button(page, "稍后").click();
  await button(page, "查看更新").click();
  await expect(button(page, "下载更新")).toBeEnabled();
  expect(
    await page.evaluate(() => window.fixture.updateActions.map((a) => a.command)),
  ).not.toContain("desktop_update_download");
});
test("download survives settings changes, cancellation and stale events", async ({ page }) => {
  await page.goto(about + "&holdUpdate");
  await button(page, "下载更新").click();
  await page.getByRole("link", { name: "通用设置" }).click();
  await expect(page.getByRole("link", { name: /关于.*下载中/ })).toBeVisible();
  await page.getByRole("link", { name: /关于/ }).click();
  await button(page, "取消下载").click();
  await page.evaluate(async () => {
    const { events } = await import("/src/lib/bindings.ts");
    await events.desktopUpdateChanged.emit({ revision: 1, status: "current" });
  });
  await expect(button(page, "下载更新")).toBeEnabled();
});
test("unknown task state and integrity failure do not offer installation", async ({ page }) => {
  await page.goto(about);
  await page.evaluate(() => {
    window.fixture.failTasks = true;
  });
  await button(page, "下载更新").click();
  await expect(page.getByText(/无法确认能否安装/)).toBeVisible();
  await expect(button(page, "检查更新")).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.failTasks = false;
  });
  await button(page, "重新检查").click();
  await expect(button(page, "安装并重启")).toBeEnabled();
  await page.evaluate(() =>
    window.fixture.publishUpdate({ status: "available", problem: "signature" }),
  );
  await expect(page.getByText(/未通过安全校验/)).toBeVisible();
  await expect(button(page, "安装并重启")).toHaveCount(0);
  await button(page, "重新检查").click();
  await expect(button(page, "下载更新")).toBeVisible();
});

test("a notice opens About once, returns to the gear, and never starts a download", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&updateFixture=1&onboardingCompleted=1");
  const gear = page.locator('[data-settings-opener="gear"]');
  await expect(gear).toHaveAccessibleName(/设置.*有新版/);
  await button(page, "查看更新").click();
  await expect(button(page, "下载更新")).toBeEnabled();
  await expect
    .poll(() => page.evaluate(() => window.fixture.updateActions.map((a) => a.intent)))
    .toEqual(["notified", "notification"]);
  await button(page, "退出设置").click();
  await expect(gear).toBeFocused();
  await page.evaluate(() =>
    window.fixture.publishUpdate({ status: "available", notified: false }),
  );
  await page.evaluate(() =>
    window.fixture.publishUpdate({
      status: "available",
      offer: { version: "2.0.0" },
      notified: false,
    }),
  );
  await expect
    .poll(() => page.evaluate(() => window.fixture.updateActions.map((a) => a.intent)))
    .toEqual(["notified", "notification", "notified"]);
  await expect(page.getByText("发现新版本 2.0.0")).toBeVisible();
});

test("legacy and offline updates have no unsupported actions", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(about + "&locale=en&theme=dark");
  await expect(button(page, "Download update")).toBeVisible();
  await expect(page.getByText("Reorder your listening queue")).toBeVisible();
  await page.evaluate(() =>
    window.fixture.publishUpdate({
      offer: { version: "1.0.0", notes: "旧版说明" + "a".repeat(320) },
    }),
  );
  await expect(page.getByText(/旧版说明/)).toBeVisible();
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  await page.evaluate(() =>
    window.fixture.publishUpdate({
      status: "failed",
      problem: "check",
      pending: true,
      offer: null,
    }),
  );
  await expect(page.getByRole("alert")).toContainText("verify the version and signature");
  await expect(button(page, "Install and restart")).toHaveCount(0);
  await page.evaluate(() =>
    window.fixture.publishUpdate({
      status: "ready",
      pending: false,
      offer: { version: "1.0.0" },
    }),
  );
  await expect(button(page, "Install and restart")).toBeEnabled();
  await page.evaluate(() => window.fixture.publishUpdate({ status: "disabled", offer: null }));
  await expect(button(page, "Install and restart")).toHaveCount(0);
  await expect(button(page, "Download update")).toHaveCount(0);
});

test("modal postpones notification, background completion announces once", async ({ page }) => {
  await page.goto("/?fixture=desktop&updateFixture=1&onboardingCompleted=1&failUpdateRead");
  const gear = page.locator('[data-settings-opener="gear"]');
  await expect(gear).toBeVisible();
  await page.evaluate(async () => {
    const modal = document.createElement("dialog");
    modal.setAttribute("role", "dialog");
    document.body.append(modal);
    modal.showModal();
    window.fixture.failStatus = false;
    await window.fixture.publishUpdate({ status: "available" });
  });
  await expect(gear).toHaveAccessibleName(/有新版/);
  await expect(button(page, "查看更新")).toHaveCount(0);
  await page.evaluate(() => document.querySelector("dialog[open]").remove());
  await expect(button(page, "查看更新")).toBeVisible();
  await page.evaluate(async () => {
    await window.fixture.publishUpdate({ status: "downloading" });
  });
  await expect(gear).toHaveAccessibleName(/下载中/);
  await page.evaluate(() => window.fixture.publishUpdate({ status: "ready" }));
  await expect(page.getByText(/已下载，可稍后安装/)).toBeVisible();
  await page.evaluate(() => window.fixture.publishUpdate({ status: "ready" }));
  await expect(gear).toHaveAccessibleName(/待安装/);
  await expect(page.getByText(/已下载，可稍后安装/)).toHaveCount(1);
  expect(await page.evaluate(() => window.fixture.updateInstallCalls ?? 0)).toBe(0);
});

test("deferring a ready update stops task checks and reopening refreshes them", async ({page}) => {
  await page.goto(about + "&updateBusy");
  await button(page, "下载更新").click();
  await expect(page.getByText(/正在导出音频/)).toBeVisible();
  await button(page, "稍后").click();
  const reads = () => page.evaluate(() => window.fixture.taskReads);
  const before = await reads();
  expect(before).toBeGreaterThan(0);
  await page.evaluate(() => {
    window.fixture.updateActiveTasks = 0;
    window.dispatchEvent(new Event("focus"));
  });
  expect(await reads()).toBe(before);
  await button(page, "查看更新").click();
  await expect(button(page, "安装并重启")).toBeEnabled();
  expect(await reads()).toBeGreaterThan(before);
});

test("About shows the TaleTwill identity and loads both brand assets", async ({ page }) => {
  await page.goto("/settings?section=about&fixture=desktop&updateFixture=1");
  await expect(page.getByRole("heading", { name: "TaleTwill · 织声" })).toBeVisible();
  for (const name of ["logo", "mascot"]) {
    const image = page.locator(`img[src*="${name}.png"], img[src*="/${name}-"]`).first();
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBeGreaterThan(0);
  }
});
