import { expect, test } from "@playwright/test";

test("book narration settings follow chapters and survive reopening the book", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1");
  const guide = page.getByRole("button", { name: "选择朗读方式" });
  const settings = page.getByRole("button", { name: "本书音频设置", exact: true });
  await expect(guide).toBeVisible();
  const icon = settings.locator("svg");
  for (const width of [1280, 900]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(async () => {
      const [dot, headphones] = await Promise.all([guide.boundingBox(), icon.boundingBox()]);
      if (!dot || !headphones) return Infinity;
      return Math.hypot(dot.x + dot.width / 2 - headphones.x - headphones.width,
        dot.y + dot.height / 2 - headphones.y);
    }).toBeLessThan(2);
  }
  await guide.click();
  await expect(page.getByRole("dialog", { name: "选择朗读方式" })).toBeVisible();
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "本书音频设置" });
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


test("generating audio reveals a separate, dismissible clip-track hint", async ({page}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const hint = page.getByRole("button", {name:"查看片段轨道"});
  await expect(hint).toHaveCount(0);
  await page.getByRole("button", {name:"开始听", exact:true}).click();
  await hint.click();
  await expect(page.getByRole("dialog", {name:"查看片段轨道"})).toBeVisible();
  await page.getByRole("button", {name:"更多播放与制作操作",exact:true}).click();
  await expect(page.locator('[data-slot="audio-track-scroll"]')).toBeVisible();
  await expect(hint).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("fixture-track-guide"))).toBe("seen");
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-audio-guide"))).toBeNull();
});
