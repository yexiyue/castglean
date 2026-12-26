import { expect, test } from "@playwright/test";

const names = {
  zh: {
    nav: "应用导航",
    home: "工程首页",
    voices: "音色中心",
    models: "模型中心",
    settings: "设置",
  },
  en: {
    nav: "Application navigation",
    home: "Project home",
    voices: "Voice center",
    models: "Model Center",
    settings: "Settings",
  },
};

async function clickWithoutMoving(page, item) {
  await item.hover();
  const before = await item.boundingBox();
  await page.mouse.down();
  const pressed = await item.evaluate((element) => {
    element.getAnimations().forEach((animation) => animation.finish());
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
  await page.mouse.up();
  expect(pressed).toEqual(before);
  return before;
}

for (const [locale, labels] of Object.entries(names)) {
  for (const theme of ["light", "dark"]) {
    test(`icon navigation ${locale} ${theme}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: 1024, height: 680 });
      await page.goto(`/?fixture=desktop&onboardingCompleted=1&locale=${locale}&theme=${theme}`);
      const rail = page.locator('[data-slot="library-sidebar"]');
      const nav = rail.getByRole("navigation", { name: labels.nav, exact: true });
      const home = nav.getByRole("link", { name: labels.home, exact: true });
      const voices = nav.getByRole("link", { name: labels.voices, exact: true });
      const models = nav.getByRole("link", { name: labels.models, exact: true });
      const settings = page.getByRole("button", { name: labels.settings, exact: true });
      const fill = (item) => item.locator('svg[data-icon="filled"]');
      const current = rail.locator('[aria-current="page"]');

      for (const item of [home, voices, models, settings]) {
        await expect(item.locator('[data-slot="rail-icon"][aria-hidden="true"]')).toBeVisible();
        await expect(item).toHaveText("");
      }
      await expect(home.locator("img")).toHaveCount(0);
      await expect(current).toHaveCount(1);
      await expect(home).toHaveAttribute("aria-current", "page");
      await expect(fill(home)).toHaveCSS("opacity", "1");
      await expect(fill(voices)).toHaveCSS("opacity", "0");
      await expect(fill(models)).toHaveCSS("opacity", "0");
      await expect(home).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");

      await models.hover();
      const tooltip = page.locator('[data-slot="tooltip-content"]');
      await expect(tooltip.getByText(labels.models, { exact: true })).toBeVisible();
      await expect(fill(models)).toHaveCSS("opacity", "0");
      const modelPosition = await clickWithoutMoving(page, models);
      await page.waitForURL((url) => url.pathname === "/models");
      await expect.poll(() => models.boundingBox()).toEqual(modelPosition);
      await expect(current).toHaveCount(1);
      await expect(models).toHaveAttribute("aria-current", "page");
      await expect(fill(models)).toHaveCSS("opacity", "1");
      await expect(fill(home)).toHaveCSS("opacity", "0");
      await page.mouse.move(150, 300);
      await rail.screenshot({
        path: testInfo.outputPath("navigation-models.png"),
        animations: "disabled",
      });

      await home.focus();
      await page.keyboard.press("Tab");
      await expect(voices).toBeFocused();
      await expect(voices).not.toHaveCSS("box-shadow", "none");
      await expect(fill(voices)).toHaveCSS("opacity", "0");
      await page.keyboard.press("Enter");
      await page.waitForURL((url) => url.pathname === "/voices");
      await expect(current).toHaveCount(1);
      await expect(voices).toHaveAttribute("aria-current", "page");
      await expect(fill(voices)).toHaveCSS("opacity", "1");

      await expect(settings).toHaveCount(1);
      const settingsPosition = await clickWithoutMoving(page, settings);
      await page.waitForURL((url) => url.pathname === "/settings");
      await expect.poll(() => settings.boundingBox()).toEqual(settingsPosition);
      await expect(current).toHaveCount(1);
      await expect(settings).toHaveAttribute("aria-current", "page");
      await expect(fill(settings)).toHaveCSS("opacity", "1");
      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(fill(home)).toHaveCSS("transition-duration", "0s");
      const homePosition = await clickWithoutMoving(page, home);
      await page.waitForURL((url) => url.pathname === "/");
      await expect.poll(() => home.boundingBox()).toEqual(homePosition);
      await expect(home).toHaveAttribute("aria-current", "page");
      await expect(fill(home)).toHaveCSS("opacity", "1");
    });
  }
}
