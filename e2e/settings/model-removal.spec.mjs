import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 730, height: 540 } });
const removals = (page) =>
  page.evaluate(() =>
    window.fixture.calls
      .filter((c) => c.command === "remove_model")
      .map((c) => c.args),
  );

test("deletion needs fresh consent after cancellation and partial removal", async ({
  page,
}) => {
  await page.goto(
    "/models?fixture=desktop&model=kokoro%2Fkokoro&partialRemoval&locale=en&theme=dark",
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  const check = page.getByRole("checkbox");
  await button("Delete model").click();
  await expect(page.getByText(/Estimated space.*12 MB/)).toBeVisible();
  await expect(page.getByText(/shares these files/)).toHaveCount(0);
  await expect(button("Confirm deletion")).toBeDisabled();
  await check.click();
  await button("Cancel").click();
  expect(await removals(page)).toEqual([]);
  await button("Delete model").click();
  await expect(check).not.toBeChecked();
  await check.click();
  await button("Confirm deletion").click();
  await expect(page.getByText(/Removed 2 MB\. 10 MB remaining/)).toBeVisible();
  await button("Check again").click();
  await expect(button("Confirm deletion")).toBeDisabled();
  await check.click();
  await button("Confirm deletion").click();
  await expect(page.getByText("Removed 10 MB from Kokoro")).toBeVisible();
  await expect(button("Delete model")).toHaveCount(0);
  expect(await removals(page)).toEqual(
    ["plan-2", "plan-3"].map((token) => ({
      backend: "kokoro",
      model: "kokoro",
      token,
    })),
  );
});

test("design model warns about shared alias and wraps the cache path", async ({
  page,
}) => {
  await page.goto(
    "/models?fixture=desktop&model=design%2Fqwen-design&alias=backend%2Fmodel",
  );
  await page.getByRole("button", { name: "删除模型" }).click();
  await expect(page.getByText(/backend\/model 共用这些文件/)).toBeVisible();
  await expect(
    page.locator("code").filter({ hasText: "design/qwen-design" }),
  ).toBeVisible();
  const path = page.getByText(/^\/fixture\//);
  await expect(path).toBeVisible();
  expect(await path.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.keyboard.press("Escape");
  await expect(path).toHaveCount(0);
  expect(await removals(page)).toEqual([]);
});

test("busy model cannot be deleted", async ({ page }) => {
  await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro&removalBusy");
  await page.getByRole("button", { name: "删除模型" }).click();
  await expect(page.getByText(/模型正在使用/)).toBeVisible();
  await expect(page.getByRole("checkbox")).toHaveCount(0);
  expect(await removals(page)).toEqual([]);
});

for (const residue of [true, false]) {
  test(`only selected missing model is probed, residue=${residue}`, async ({
    page,
  }) => {
    await page.goto(
      "/models?fixture=desktop&sharedDesign&unready&model=kokoro%2Fkokoro" +
        (residue ? "&residue" : ""),
    );
    const probes = () =>
      page.evaluate(() =>
        window.fixture.calls
          .filter((c) => c.command === "has_model_residue")
          .map((c) => c.args),
      );
    await expect
      .poll(probes)
      .toContainEqual({ backend: "kokoro", model: "kokoro" });
    expect((await probes()).every((args) => args.backend === "kokoro")).toBe(
      true,
    );
    const remove = page.getByRole("button", { name: "删除模型" });
    await expect(remove).toHaveCount(residue ? 1 : 0);
    if (residue) {
      await remove.click();
      await page.getByRole("checkbox").click();
      await page.getByRole("button", { name: "确认删除" }).click();
      await expect(page.getByText(/已从 Kokoro 删除/)).toBeVisible();
      await expect(remove).toHaveCount(0);
    }
  });
}
for (const state of ["interruptedRemoval", "pausedRemoval"]) {
  test(`removal eligibility for ${state}`, async ({ page }) => {
    await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro&" + state);
    await expect(page.getByRole("dialog", { name: "Kokoro" })).toBeVisible();
    await expect(page.getByRole("button", { name: "删除模型" })).toHaveCount(
      state === "interruptedRemoval" ? 1 : 0,
    );
    expect(
      await page.evaluate(() =>
        window.fixture.calls.some((c) => c.command === "has_model_residue"),
      ),
    ).toBe(false);
  });
}

for (const [flag, message] of [
  ["changedRemoval", /模型文件已变化/],
  ["failedRemoval", /请检查目录权限/],
  ["unsafeRemoval", /无法确认这些文件可以安全删除/],
]) {
  test(`${flag} invalidates consent and shows a localized reason`, async ({
    page,
  }) => {
    await page.goto("/models?fixture=desktop&model=kokoro%2Fkokoro&" + flag);
    await page.getByRole("button", { name: "删除模型" }).click();
    if (flag !== "unsafeRemoval") {
      await page.getByRole("checkbox").click();
      await page
        .getByRole("button", { name: "确认删除" })
        .evaluate((button) => {
          button.click();
          button.click();
        });
    }
    await expect(page.getByText(message)).toBeVisible();
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    expect(await removals(page)).toHaveLength(flag === "unsafeRemoval" ? 0 : 1);
  });
}
