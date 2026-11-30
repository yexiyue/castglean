import { expect, test } from "@playwright/test";

async function expectHintOnIcon(page, guide, button) {
  const icon = button.locator("svg");
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => {
      const [dot, glyph] = await Promise.all([guide.boundingBox(), icon.boundingBox()]);
      if (!dot || !glyph) return Infinity;
      return Math.hypot(dot.x + dot.width / 2 - glyph.x - glyph.width,
        dot.y + dot.height / 2 - glyph.y);
    }).toBeLessThan(2);
  }
}

test("book narration settings follow chapters and survive reopening the book", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1");
  const guide = page.getByRole("button", { name: "选择朗读方式" });
  const settings = page.getByRole("button", { name: "本书音频设置", exact: true });
  await expect(guide).toBeVisible();
  await expectHintOnIcon(page, guide, settings);
  await guide.click();
  await expect(page.getByRole("dialog", { name: "选择朗读方式" })).toBeVisible();
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "本书音频设置" });
  await expect(dialog.getByRole("radio", { name: "连续播放" })).toBeChecked();
  await expect(dialog).not.toContainText("山海之间");
  await dialog.getByRole("radio", { name: "播完本章停止" }).check();
  await dialog.getByRole("radio", { name: "Metal" }).check();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: /Bella/ }).last().click();
  await dialog.getByRole("radio", { name: "多角色" }).check();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await settings.click();
  await expect(dialog.getByRole("radio", { name: "多角色" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "Metal" })).toBeChecked();
  await page.reload();
  await settings.click();
  await expect(dialog.getByRole("radio", { name: "播完本章停止" })).toBeChecked();
  await expect(guide).toHaveCount(0);
  await expect(dialog.getByRole("radio", { name: "多角色" })).toBeChecked();
  await dialog.getByRole("radio", { name: "单音色旁白" }).check();
  await expect(dialog.getByRole("combobox")).toContainText("Bella");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "开始听", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.find(c => c.command === "chapter_audio_start")?.args.input))
    .toMatchObject({ mode: "narrator", device: "metal", voice: { model: "other", voice: "af_bella" } });
});

test("the first-use hint can be dismissed without changing narration", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=en&theme=dark");
  await page.getByRole("button", { name: "Choose narration" }).click();
  await page.getByRole("button", { name: "Got it", exact: true }).click();
  await expect(page.getByRole("button", { name: "Choose narration" })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "Start listening" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Choose narration" })).toHaveCount(0);
});


test("the track opens directly while the only hint stays on audio settings", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await page.getByRole("button", { name: "开始听", exact: true }).click();
  const toggle = page.getByRole("button", { name: "更多播放与制作操作", exact: true });
  await expect(toggle).toBeVisible();
  await expect(page.locator(".chapter-feature-beacon")).toHaveCount(1);
  await expectHintOnIcon(page, page.getByRole("button", { name: "选择朗读方式" }),
    page.getByRole("button", { name: "本书音频设置", exact: true }));
  await toggle.click();
  await expect(page.locator('[data-slot="audio-track-scroll"]')).toBeVisible();
  await expect(page.getByRole("button", { name: "选择朗读方式" })).toBeVisible();
});

test("an open book follows host mode changes while keeping its device override", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&platform=windows&locale=en&theme=dark");
  await page.setViewportSize({ width: 900, height: 720 });
  await page.getByRole("button", { name: "Book audio settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Book audio settings" });
  const automatic = settings.getByRole("radio", { name: "Automatic (recommended)", exact: true });
  const cpu = settings.getByRole("radio", { name: "CPU", exact: true });
  const narrator = settings.getByRole("radio", { name: "Single narrator" });
  await expect(automatic).toBeChecked();
  await expect(settings.getByRole("radio", { name: "Metal" })).toHaveCount(0);
  await cpu.check();
  await page.evaluate(() => window.fixture.changeBookAudio("other", { kind: "mode", value: "multi_role" }));
  await expect(narrator).toBeChecked();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" }));
  await expect(settings.getByRole("radio", { name: "Multiple characters" })).toBeChecked();
  await expect(cpu).toBeChecked();
  await automatic.check();
  await page.reload();
  await page.getByRole("button", { name: "Book audio settings", exact: true }).click();
  await expect(automatic).toBeChecked();
  await expect(settings.getByRole("radio", { name: "Multiple characters" })).toBeChecked();
});
