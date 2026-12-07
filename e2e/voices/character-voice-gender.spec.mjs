import { expect } from "@playwright/test";
import { test } from "../managed-browser.mjs";

for (const [locale, theme] of [["zh", "light"], ["zh", "dark"], ["en", "light"], ["en", "dark"]]) {
  test(`character voice gender · ${locale} · ${theme}`, async ({ flowBrowser }) => {
    const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
    const en = locale === "en";
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&windowFixture=1&profileRecovery=1&locale=${locale}&theme=${theme}`);
    await page.evaluate(() => {
      const target = { kind: "character", character_id: "character-a" };
      window.fixture.setAnalyzedGender(target, "female");
      window.fixture.castBindings = [{
        bindingId: "voice",
        target,
        voice: { kind: "preset", backend: "kokoro", model: "1.1-zh-g2pw", voice: "zf_001" },
        revision: 1,
        origin: { origin: "automatic", run_id: "analysis", basis: "matched", reason: null },
        validity: "valid",
      }];
    });
    await page.getByRole("button", { name: en ? "Project characters" : "工程角色", exact: true }).click();
    const setting = page.getByLabel(en ? "Voice gender for 阿岚" : "阿岚 的配音性别", { exact: true });
    await expect(setting).toHaveCount(0);
    await page.getByRole("button", { name: /阿岚/ }).first().click();
    await expect(setting).toHaveValue("");
    await expect(page.getByText(en ? "Female voice · From chapter analysis" : "女声 · 来自归属分析", { exact: true })).toBeVisible();
    await expect(page.getByText(en ? "Matched by voice gender" : "按配音性别匹配", { exact: true })).toBeVisible();
    await setting.selectOption("male");
    await expect(setting).toHaveValue("male");
    await expect(page.getByText(en ? "Male voice · Set manually (analysis: Female voice)" : "男声 · 人工设置（分析为女声）", { exact: true })).toBeVisible();
    await setting.selectOption("");
    await expect(setting).toHaveValue("");
    await expect(page.getByText(en ? "Female voice · From chapter analysis" : "女声 · 来自归属分析", { exact: true })).toBeVisible();
    await page.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);
    for (const [basis, reason, label] of [
      ["provisional", null, en ? "Provisional voice" : "待定音色"],
      ["narrator_fallback", "no_matching_voice", en ? "Read by narrator · No matching voice available" : "旁白代读 · 无可用的同性别音色"],
    ]) {
      await page.evaluate(([basis, reason]) => {
        Object.assign(window.fixture.castBindings[0].origin, { basis, reason });
      }, [basis, reason]);
      await setting.selectOption("male");
      await expect(page.getByText(label, { exact: true })).toBeVisible();
      await setting.selectOption("");
      await expect(setting).toHaveValue("");
    }
    await page.screenshot({ path: `src-tauri/target/workbench-acceptance/voice-gender-${locale}-${theme}.png` });
  });
}
