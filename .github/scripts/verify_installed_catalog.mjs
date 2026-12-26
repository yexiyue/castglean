// Only the CI process launching the installed WebView sets its loopback debugging flag.
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { chromium, expect } from "@playwright/test";

async function connectToInstalledApp() {
  for (let attempt = 0; attempt < 60; attempt++) {
    const browser = await chromium
      .connectOverCDP("http://127.0.0.1:9222", { timeout: 2000 })
      .catch(() => null);
    if (browser) {
      const page = browser.contexts()
        .flatMap((context) => context.pages())
        .find((p) => new URL(p.url()).hostname === "tauri.localhost");
      if (page) return { browser, page };
      await browser.close();
    }
    await delay(1000);
  }
  throw new Error("Installed CastGlean WebView2 did not start");
}

const catalog = JSON.parse(await readFile("src-tauri/src/voices/official/catalog.json", "utf8"));
const { browser, page } = await connectToInstalledApp();
try {
  await page.goto(
    new URL(
      `/voices?officialId=${encodeURIComponent(catalog.voices[0].id)}`,
      page.url(),
    ).href,
  );
  const dialog = page.getByRole("dialog");
  const list = dialog.getByRole("listitem");
  await expect(list.getByText(catalog.voices[0].name, { exact: true })).toBeVisible({ timeout: 30000 });
  await dialog.locator("input").first().fill("");
  for (const { name } of catalog.voices) {
    await expect(list.getByText(name, { exact: true })).toHaveCount(1, { timeout: 30000 });
  }
  console.log(`Installed WebView2 rendered all ${catalog.voices.length} voices from catalog ${catalog.release}.`);
} finally {
  await browser.close();
}
