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

test("manual source checks respect consent and omit the custom address", async ({page}) => {
  await page.route("**/src/lib/posthog-config.ts*", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `
      export const US_INGEST = "https://analytics.invalid";
      export const desktopPostHogConfig = () => ({ apiHost: US_INGEST, apiKey: "phc_fixture" });
      export const usDesktopProjectKey = () => "phc_fixture";
    `,
  }));
  await page.route("**/posthog-js*no-external.js*", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `
      window.checks = [];
      export default {
        init(_, options) { this.filter = options.before_send; },
        opt_in_capturing() {}, identify() {}, opt_out_capturing() {},
        capture(event, properties) {
          if (event === "download_source_rechecked") window.checks.push(this.filter({ event, properties }));
        }
      };
    `,
  }));
  await page.goto("/?fixture=desktop&empty&savedAlpha&internalInstall");
  const editor = page.getByRole("region", { name: "模型下载" });
  const recheck = editor.getByRole("button", { name: "重新检测" });
  const checks = () => page.evaluate(() => window.checks);
  await expect(editor).toContainText("样本未验证");
  expect(await checks()).toEqual([]);
  await recheck.click();
  await expect.poll(checks).toHaveLength(1);
  const [event] = await checks();
  expect(event.properties).toMatchObject({ strategy: "custom", is_internal: true });
  expect(JSON.stringify(event)).not.toContain("hf-mirror.com");
  await page.getByRole("switch", { name: "匿名使用分析" }).click();
  await expect(page.getByRole("switch", { name: "匿名使用分析" })).not.toBeChecked();
  await recheck.click();
  await expect(editor).toContainText("样本未验证");
  expect(await checks()).toHaveLength(1);
});
