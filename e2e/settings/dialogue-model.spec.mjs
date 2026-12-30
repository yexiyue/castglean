import { expect, test } from "@playwright/test";

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`Bandit is optional and discloses the weights before download (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 560 });
    const zh = locale === "zh";
    const button = (name) => page.getByRole("button", { name, exact: true });
    const preparations = () => page.evaluate(() => window.fixture.calls.filter((c) =>
      c.command === "prepare_model").map((c) => c.args));
    await page.goto(`/models?fixture=desktop&dialogueModel&locale=${locale}&theme=${theme}`);
    await expect(button("Kokoro")).toBeVisible();
    await expect(button("Bandit v2")).toHaveCount(0);
    await page.getByRole("tab", { name: zh ? "分析模型" : "Analysis models" }).click();
    if (zh) await page.getByRole("searchbox", { name: "搜索模型" }).fill("提取人声");
    await button("Bandit v2").click();
    const details = page.getByRole("dialog", { name: "Bandit v2" });
    await expect(details).toContainText("fixture/bandit · 12 MB · CC BY-SA 4.0");
    await expect(details).not.toContainText(/预置音色|Included voices/);
    const prepare = details.getByRole("button", { name: zh ? "准备模型" : "Prepare model" });
    await prepare.click();
    const confirm = page.getByRole("dialog").filter({ hasText: "/synthetic/cache" });
    for (const value of ["fixture/bandit", "12 MB", "CC BY-SA 4.0", "9 MB"]) {
      await expect(confirm).toContainText(value);
    }
    expect(await confirm.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    expect(await preparations()).toEqual([]);
    await prepare.click();
    await confirm.getByRole("button", { name: zh ? "开始准备" : "Start preparation" }).click();
    await expect(details.getByRole("button", { name: zh ? "验证可用性" : "Verify availability" })).toBeVisible();
    expect(await preparations()).toEqual([{ backend: "dialogue", model: "bandit-v2-speech", fingerprint: "dialogue-plan" }]);
  });
}
