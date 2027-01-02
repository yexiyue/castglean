import { expect, test } from "@playwright/test";

for (const en of [false, true]) {
  test(`ROCm installation, automatic fallback and selection (${en ? "en" : "zh"})`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: en ? 730 : 1060, height: 640 });
    await page.goto(
      "/settings?section=speech&fixture=desktop&platform=windows&rocm=runtime_missing" +
        (en ? "&theme=dark&locale=en" : ""),
    );
    const section = page.locator('[data-slot="inference-acceleration"]');
    const check = section.getByRole("button", {
      name: en ? "Check again" : "重新检测",
    });
    await expect(section).toContainText("Vulkan");
    await expect(section).not.toContainText("ROCM_PATH");
    const install = section.getByRole("button", {
      name: en ? "Install ROCm" : "安装 ROCm",
    });
    await expect(install).toBeVisible();
    await section.screenshot({ path: test.info().outputPath("rocm.png") });
    await install.click();
    await expect(section).toContainText(
      en ? "Preferred device: ROCm" : "当前首选 ROCm",
    );
    await section.getByRole("button", { name: en ? "Remove" : "移除" }).click();
    await section
      .getByRole("button", { name: en ? "Confirm removal" : "确认移除" })
      .click();
    await expect(install).toBeVisible();
    await page.evaluate(() => {
      window.fixture.rocmStatus = "failed";
    });
    await check.click();
    await expect(section).toContainText(en ? "self-test failed" : "自检未通过");
    await page.evaluate(() => {
      window.fixture.rocmStatus = "enabled";
    });
    await check.click();
    await expect(section).toContainText(
      en ? "Preferred device: ROCm" : "当前首选 ROCm",
    );
    await section.getByRole("combobox").click();
    await page.getByRole("option", { name: "Vulkan" }).click();
    await expect(section.getByRole("combobox")).toContainText("Vulkan");
    await page.evaluate(() => {
      window.fixture.vulkanStatus = "failed";
      window.fixture.rocmStatus = "failed";
    });
    await check.click();
    await expect(section).toContainText(
      en ? "selected device is unavailable" : "所选设备不可用",
    );
    await section.getByRole("combobox").click();
    await page.getByRole("option", { name: /自动|Automatic/ }).click();
    await expect(section).toContainText(
      en ? "Vulkan self-test failed" : "Vulkan 自检未通过",
    );
  });
}

test("Windows setup installs CUDA without leaving the wizard", async ({
  page,
}) => {
  await page.goto(
    "/?fixture=desktop&empty=1&platform=windows&cuda=runtime_missing",
  );
  const section = page.locator('[data-slot="inference-acceleration"]');
  await expect(section).toContainText("当前首选 Vulkan");
  await expect(section).not.toContainText("Toolkit");
  await page.evaluate(() => {
    window.fixture.componentError = "download";
  });
  await section.getByRole("button", { name: "安装 CUDA" }).click();
  await expect(section.getByRole("alert")).toContainText("校验失败");
  await page.evaluate(() => {
    window.fixture.componentError = null;
  });
  await section.getByRole("button", { name: "安装 CUDA" }).click();
  await expect(section).toContainText("当前首选 CUDA");
  await section.getByRole("button", { name: "安装 cuDNN" }).click();
  await expect(section.locator('[data-slot="component-cudnn"]')).toContainText(
    "已安装",
  );
  const cuda = section.locator('[data-slot="component-cuda"]');
  await cuda.getByRole("button", { name: "移除" }).click();
  await expect(cuda).toContainText("请先移除");
  await expect(cuda.getByRole("button", { name: "确认移除" })).toHaveCount(0);
  await cuda.getByRole("button", { name: "取消" }).click();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "plugin:opener|open_url"),
    ),
  ).toBe(false);
});
test("cancelling a component keeps Vulkan available", async ({ page }) => {
  await page.goto(
    "/settings?section=speech&fixture=desktop&platform=windows&rocm=unsupported&slow=1",
  );
  const section = page.locator('[data-slot="inference-acceleration"]');
  const install = section.getByRole("button", { name: "安装 ROCm" });
  await install.click();
  await expect(section).toContainText("1.2 MB");
  await section.getByRole("button", { name: "取消" }).click();
  await expect(install).toBeVisible();
  await expect(section).toContainText("当前首选 Vulkan");
});

test("ROCm update and failed repair preserve the working device", async ({
  page,
}) => {
  await page.goto(
    "/settings?section=speech&fixture=desktop&platform=windows&rocm=unsupported&outdated=1",
  );
  const section = page.locator('[data-slot="inference-acceleration"]');
  const row = section.locator('[data-slot="component-rocm"]');
  await row.getByRole("button", { name: "更新" }).click();
  await expect(section).toContainText("当前首选 ROCm");
  await page.evaluate(() => {
    window.fixture.componentError = "probe";
  });
  await row.getByRole("button", { name: "修复" }).click();
  await expect(section.getByRole("alert")).toContainText("原有设置已保留");
  await expect(section).toContainText("当前首选 ROCm");
  await expect(row).toContainText("已安装");
});
