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
      name: en ? "Download ROCm" : "下载 ROCm",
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
  await expect(section).toContainText("程序 48.8 MB");
  await page.evaluate(() => {
    window.fixture.componentError = "download";
  });
  await section.getByRole("button", { name: "下载 CUDA" }).click();
  await expect(section.getByRole("alert")).toContainText("下载中断");
  await page.evaluate(() => {
    window.fixture.componentError = null;
  });
  await section.getByRole("button", { name: "重试" }).click();
  await expect(section).toContainText("当前首选 CUDA");
  const ready = section.locator('[data-slot="component-cuda"]');
  await expect(ready).toContainText("使用系统运行库");
  await expect(ready).not.toContainText(/MB|修复/);
  await section.getByRole("button", { name: "下载 cuDNN" }).click();
  await expect(section.locator('[data-slot="component-cudnn"]')).toContainText(
    "已就绪",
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
  const install = section.getByRole("button", { name: "下载 ROCm" });
  await install.click();
  await expect(section).toContainText("1.2 MB");
  await expect(section.getByRole("combobox")).toBeDisabled();
  await expect(
    section.getByRole("button", { name: "重新检测" }),
  ).toBeDisabled();
  await section.getByRole("button", { name: "取消" }).click();
  await expect(section.getByRole("button", { name: "继续下载" })).toBeVisible();
  await expect(section).toContainText("已缓存 1.2 MB");
  await expect(section.getByRole("combobox")).toBeEnabled();
  await expect(section).toContainText("当前首选 Vulkan");
});

test("ROCm update and failed repair preserve fallback after a failed probe", async ({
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
    window.fixture.rocmStatus = "failed";
  });
  await section.getByRole("button", { name: "重新检测" }).click();
  await row.getByRole("button", { name: "修复" }).click();
  await expect(section.getByRole("alert")).toContainText("原有设置已保留");
  await expect(section).toContainText("当前首选 Vulkan");
  await expect(row).not.toContainText("已就绪");
});

test("CUDA download progress stays distinct from readiness", async ({
  page,
}) => {
  await page.setViewportSize({ width: 740, height: 700 });
  await page.goto(
    "/settings?section=speech&fixture=desktop&platform=windows&cuda=runtime_missing&slow=1",
  );
  const row = page.locator('[data-slot="component-cuda"]');
  await row.getByRole("button", { name: "下载 CUDA" }).click();
  await expect(row.getByRole("progressbar")).toBeVisible();
  await expect(row).toContainText("1.2 MB / 48.8 MB");
  await expect(row).toContainText("2.5 MB/s");
  await row.screenshot({ path: test.info().outputPath("progress.png") });
  await page.evaluate(() => {
    window.fixture.componentProgress = {
      ...window.fixture.componentProgress,
      phase: {
        kind: "download",
        part: { kind: "runtime", index: 2, count: 4 },
        received: 2000000,
        total: 8000000,
      },
    };
  });
  await expect(row).toContainText("下载运行库（2/4）");
  await expect(row).toContainText("2 MB / 8 MB");
  for (const [kind, label] of [
    ["unpacking", "正在解压"],
    ["checking", "正在检测运行环境"],
    ["cancelling", "正在取消"],
  ]) {
    await page.evaluate((kind) => {
      window.fixture.componentProgress = {
        ...window.fixture.componentProgress,
        phase: { kind },
        cancellable: kind !== "cancelling",
      };
    }, kind);
    await expect(row).toContainText(label);
    await expect(row).not.toContainText(/已就绪|修复|MB/);
  }
});
test("ready CUDA in Windows settings has no pending download", async ({
  page,
}) => {
  await page.goto(
    "/settings?section=speech&fixture=desktop&platform=windows&cuda=ready",
  );
  const row = page.locator('[data-slot="component-cuda"]');
  await expect(row).toContainText("已就绪");
  await expect(row).toContainText("使用系统运行库");
  await expect(row).not.toContainText(/MB|修复|下载/);
  await row.screenshot({ path: test.info().outputPath("ready.png") });
});

test("ROCm failure keeps verified packages across settings visits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 740, height: 650 });
  await page.goto(
    "/settings?fixture=desktop&section=speech&platform=windows&rocm=unsupported&gpuCache=probe",
  );
  const row = page.locator('[data-slot="component-rocm"]');
  await expect(row).toContainText("已缓存 975 MB");
  await expect(row).not.toContainText("最多下载");
  await expect(row.getByRole("alert")).toContainText("自检未通过");
  await row.screenshot({ path: test.info().outputPath("cache.png") });
  await row.getByRole("button", { name: "重新检测 ROCm" }).click();
  await expect(row).toContainText("已就绪");
  await expect(row).not.toContainText(/缓存|重新检测/);
});
test("pause retains a partial file and clear needs explicit confirmation", async ({
  page,
}) => {
  await page.goto(
    "/?fixture=desktop&empty=1&platform=windows&cuda=runtime_missing&slow=1",
  );
  const row = page.locator('[data-slot="component-cuda"]');
  await row.getByRole("button", { name: "下载 CUDA" }).click();
  await row.getByRole("button", { name: "暂停" }).click();
  await expect(row).toContainText("已暂停");
  await row.getByRole("button", { name: "继续下载" }).click();
  await row.getByRole("button", { name: "取消" }).click();
  await expect(row).toContainText("已取消");
  await row.getByRole("button", { name: "清除缓存" }).click();
  await row.getByRole("button", { name: "确认清除 CUDA 下载缓存" }).click();
  await expect(row).not.toContainText("已缓存");
  await expect(row.getByRole("button", { name: "下载 CUDA" })).toBeVisible();
});
test("storage can clear only the selected download cache", async ({ page }) => {
  await page.goto(
    "/settings?fixture=desktop&storageFixture=1&section=storage&platform=windows&gpuCache=probe&locale=en&theme=dark",
  );
  const row = page.locator('[data-slot="component-cache"]');
  await expect(row).toContainText("975 MB");
  await row.getByRole("button", { name: "Clear cache" }).click();
  await row
    .getByRole("button", { name: "Confirm clearing ROCm downloads" })
    .click();
  await expect(row).toHaveCount(0);
});
