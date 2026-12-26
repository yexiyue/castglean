import { expect, test } from "@playwright/test";

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`first-run telemetry can be switched off independently (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 730, height: 600 });
    await page.goto(`/?fixture=desktop&empty=1&locale=${locale}&theme=${theme}`);
    const analytics = page.getByRole("switch", { name: locale === "en" ? "Anonymous usage analytics" : "匿名使用分析" });
    const errors = page.getByRole("switch", { name: locale === "en" ? "Automatic error reports" : "自动错误报告" });
    await expect(analytics).toBeChecked({ timeout: 15000 });
    await expect(errors).toBeChecked();
    await expect(page.getByRole("paragraph").filter({ hasText: locale === "en" ? /Enabled by default on new installs/ : /新安装默认开启/ })).toHaveCount(2);
    await errors.evaluate((element) => element.scrollIntoView({block: "center"}));
    await page.screenshot({ path: testInfo.outputPath("privacy.png") });
    await analytics.click({timeout: 5000});
    await expect(analytics).not.toBeChecked();
    await expect(errors).toBeChecked();
    await errors.click();
    await expect(errors).not.toBeChecked();
    await expect(analytics).not.toBeChecked();
  });
}
