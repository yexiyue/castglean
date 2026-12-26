import { expect, test } from "@playwright/test";

async function checkTitle(surface, { wrapped = false } = {}) {
  const header = surface.locator('[data-slot="dialog-header"], header').first();
  await expect(header).toBeVisible();
  await expect(header.getByRole("heading")).toHaveCount(1);
  await expect(header.locator('p, [role="progressbar"], [data-slot="dialog-description"]')).toHaveCount(0);
  const frame = await surface.evaluate((root) => {
    const title = root.querySelector("h2").getBoundingClientRect();
    const bar = root.querySelector('[data-slot="dialog-header"], header').getBoundingClientRect();
    const close = root.querySelector('[data-slot="dialog-close"], header button').getBoundingClientRect();
    const line = parseFloat(getComputedStyle(root.querySelector("h2")).lineHeight);
    return {
      height: bar.height,
      lines: Math.round(title.height / line),
      alignment: Math.abs(title.y + line / 2 - (close.y + close.height / 2)),
      gap: close.left - title.right,
      fits: root.scrollWidth <= root.clientWidth + 1 && close.right <= window.innerWidth,
    };
  });
  expect(frame.fits).toBeTruthy();
  expect(frame.alignment).toBeLessThanOrEqual(1);
  expect(frame.gap).toBeGreaterThanOrEqual(6);
  expect(frame.lines).toBe(wrapped ? 2 : 1);
  expect(frame.height).toBeLessThanOrEqual(wrapped ? 70 : 46);
}

for (const [locale, theme, width] of [["zh", "light", 380], ["en", "dark", 720]]) {
  test("compact dialogs keep the name, scope, permission and footer reachable in " + locale, async ({ page }) => {
    await page.setViewportSize({ width, height: 450 });
    const options = "&theme=" + theme + "&locale=" + locale;
    await page.goto("/models?fixture=desktop&secondPresetModel" + options);
    const qwen = locale === "zh" ? "Qwen3 1.7B · 预置" : "Qwen3 1.7B · Preset";
    await expect(page.getByRole("button", { name: qwen, exact: true })).toBeVisible();
    const opener = page.getByRole("button", { name: "Kokoro", exact: true });
    const detail = page.getByRole("dialog", { name: "Kokoro" });
    await opener.press("Enter");
    await checkTitle(detail);
    const technical = detail.getByRole("button", { name: /技术详情|Technical details/i });
    await expect(technical).toHaveAttribute("aria-expanded", "false");
    await technical.press("Enter");
    await expect(detail.getByText(/82M .*g2pW/)).toBeVisible();
    const modelId = detail.getByText("kokoro/kokoro", { exact: true });
    await modelId.scrollIntoViewIfNeeded();
    await expect(modelId).toBeInViewport();
    await expect(detail.locator('[data-slot="dialog-footer"]')).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
    await opener.press("Enter");
    await expect(technical).toHaveAttribute("aria-expanded", "false");
    await detail.locator('[data-slot="dialog-close"]').click();
    await expect(detail).toHaveCount(0);

    await page.goto("/voices?fixture=desktop&library=library&officialFixture=1&voiceImportForm=1" + options);
    await page.getByRole("button", { name: /获取官方音色|Get official voices/i }).click();
    const catalog = page.getByRole("dialog", { name: /官方音色目录|Official Voice Catalog/i });
    const download = catalog.getByRole("button", { name: /下载筛选结果|Download matching voices/i });
    await download.press("Enter");
    const dialog = page.getByRole("dialog", { name: /导入音色包|Import voice bundle/i });
    await checkTitle(dialog);
    await expect(dialog.getByText(/仅供本地测试/).last()).toBeInViewport();
    await expect(dialog.getByRole("button", { name: /下载并检查|Download and check/i })).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(download).toBeFocused();
    expect(await page.evaluate(() => window.fixture.calls.some((call) => call.command === "official_voice_packages"))).toBe(false);
  });
}

test("a long voice title wraps clear of Close, and Escape returns to the filtered item", async ({ page }) => {
  await page.setViewportSize({ width: 380, height: 520 });
  await page.goto("/voices?fixture=desktop&manyPresetVoices=1");
  const query = page.getByRole("searchbox").first();
  await query.fill("公开音色 149");
  const trigger = page.getByRole("button", { name: /^打开音色「公开音色 149/ });
  await trigger.press("Enter");
  const inspector = page.locator('[data-slot="voice-inspector"]');
  await checkTitle(inspector, { wrapped: true });
  await expect(inspector.getByRole("heading").first()).toBeFocused();
  await expect(query).not.toBeVisible();
  await page.keyboard.press("Tab");
  await expect(inspector.getByRole("button", { name: /更多操作$/ })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(inspector.getByRole("button", { name: "关闭" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(query).toHaveValue("公开音色 149");
});

test("design model keeps its short name and exposes its variant in details", async ({ page }) => {
  await page.goto("/models?fixture=desktop&designCatalogName&locale=en&theme=dark");
  await page.getByRole("tab", { name: /voice design/i }).click();
  const title = "Qwen3 · Voice Design";
  await page.getByRole("button", { name: title, exact: true }).click();
  const detail = page.getByRole("dialog", { name: title });
  await detail.getByRole("button", { name: /technical details/i }).click();
  await expect(detail.getByText("Qwen3-TTS 1.7B VoiceDesign")).toBeVisible();
});
