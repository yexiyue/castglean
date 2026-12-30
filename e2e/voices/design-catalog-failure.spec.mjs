import { expect, test } from "@playwright/test";

test("model retry preserves creation draft and does not reload candidates", async ({
  page,
}) => {
  await page.goto("/voices/design?fixture=desktop&modelListFailure=1");
  await page.getByLabel("音色名称").fill("公开音色");
  const region = page.getByRole("region", { name: "音色设计引擎" });
  await expect(region).toContainText("模型目录读取失败");
  await expect(page.getByText("还没有候选音色")).toBeVisible();
  const reads = () =>
    page.evaluate(
      () =>
        window.fixture.calls.filter(
          (c) => c.command === "voice_studio_snapshot",
        ).length,
    );
  const initial = await reads();
  await page.evaluate(() => {
    window.fixture.failModelRead = false;
  });
  await region.getByRole("button", { name: "重试" }).click();
  await expect(page.getByLabel("设计引擎", { exact: true })).toHaveValue(
    "qwen-design",
  );
  await expect(page.getByLabel("音色名称")).toHaveValue("公开音色");
  expect(await reads()).toBe(initial);
});

test("Studio listener failure does not hide the design catalog", async ({
  page,
}) => {
  await page.goto("/voices/design?fixture=desktop&designListenFailure=1");
  await expect(page.getByText("无法读取声音工作室状态")).toBeVisible();
  await expect(page.getByLabel("设计引擎", { exact: true })).toHaveValue(
    "qwen-design",
  );
  await page.evaluate(() => {
    window.fixture.failDesignListen = false;
  });
  await page.getByRole("button", { name: "重试读取", exact: true }).click();
  await expect(page.getByText("还没有候选音色")).toBeVisible();
});
