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
  const dialog = page.getByRole("region", { name: "本书音频设置" });
  const style = dialog.getByRole("switch", { name: "自动朗读风格" });
  await expect(style).toBeChecked();
  await style.press("Space");
  await expect(style).not.toBeChecked();
  await style.press("Space");
  await expect(style).toBeChecked();
  await expect(dialog.getByRole("radio", { name: "连续播放" })).toBeChecked();
  await expect(dialog).not.toContainText("山海之间");
  await dialog.getByRole("radio", { name: "播完本章停止" }).check();
  await dialog.getByRole("radio", { name: "Metal" }).check();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: /Bella/ }).last().click();
  await dialog.getByRole("radio", { name: "多角色" }).check();
  await expect(style).toBeChecked();
  await expect(style).toHaveAccessibleDescription(/章节分析时标注语气.*保持原声/);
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
  await expect(style).toBeChecked();
  await dialog.getByRole("radio", { name: "单音色旁白" }).check();
  await expect(style).toBeChecked();
  await expect(dialog.getByRole("combobox")).toContainText("Bella");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "开始听", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.find(c => c.command === "chapter_audio_start")?.args.input))
    .toEqual({ mode: "narrator", device: "metal", voice: expect.objectContaining({ model: "other", voice: "af_bella" }) });
});

test("automatic style links to the shared model center without starting downloads or analysis", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("region", { name: "本书音频设置" });
  const style = settings.getByRole("switch", { name: "自动朗读风格" });
  const prepare = settings.getByRole("link", { name: "在模型中心准备 Liudev RoBERTa" });
  await expect(style).toBeChecked();
  await expect(style).toHaveAccessibleDescription(/单音色旁白只用本地 Liudev.*不调用 LLM/);
  await expect(prepare).toBeVisible();
  await expect(settings.getByRole("button", { name: "调整分析方式" })).toHaveCount(0);
  await settings.getByText("自动朗读风格", { exact: true }).click();
  await expect(style).not.toBeChecked();
  await expect(prepare).toHaveCount(0);
  await settings.getByText("自动朗读风格", { exact: true }).click();
  await expect(style).toBeChecked();
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(style).toBeChecked();
  await expect(settings).toContainText("分析方式：优先本地模型（未下载时用 LLM）");
  await prepare.click();
  await expect(page.getByRole("dialog", { name: "Liudev RoBERTa" })).toContainText("自动朗读风格");
  const calls = await page.evaluate(() => window.fixture.calls.map(({ command }) => command));
  expect(calls.filter(c => c === "subscribe_model_resources")).toHaveLength(1);
  expect(calls).not.toContain("prepare_model");
  expect(calls).not.toContain("model_preparation_plan");
  expect(calls).not.toContain("chapter_audio_start");
  expect(calls).not.toContain("agent_start");
  expect(calls).not.toContain("listening_batch_start");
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
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&platform=windows&locale=en&theme=dark&emotionModel=ready");
  await page.setViewportSize({ width: 900, height: 720 });
  await page.getByRole("button", { name: "Book audio settings", exact: true }).click();
  const settings = page.getByRole("region", { name: "Book audio settings" });
  const automatic = settings.getByRole("radio", { name: "Automatic (recommended)", exact: true });
  const cpu = settings.getByRole("radio", { name: "CPU", exact: true });
  const narrator = settings.getByRole("radio", { name: "Single narrator" });
  const style = settings.getByRole("switch", { name: "Automatic narration style" });
  await expect(style).toBeChecked();
  await expect(style).toHaveAccessibleDescription(/Single narrator mode uses only local Liudev.*No LLM is used/);
  await page.evaluate(() => window.fixture.changeBookAudio("other", { kind: "auto_style", value: false }));
  await expect(style).toBeChecked();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "auto_style", value: false }));
  await expect(style).not.toBeChecked();
  await style.click();
  await expect(style).toBeChecked();
  await expect(settings.getByRole("link", { name: /Liudev RoBERTa/ })).toHaveCount(0);
  await style.click();
  await expect(style).not.toBeChecked();
  await expect(automatic).toBeChecked();
  await expect(settings.getByRole("radio", { name: "Metal" })).toHaveCount(0);
  await cpu.check();
  await page.evaluate(() => window.fixture.changeBookAudio("other", { kind: "mode", value: "multi_role" }));
  await expect(narrator).toBeChecked();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" }));
  await expect(settings.getByRole("radio", { name: "Multiple characters" })).toBeChecked();
  await style.press("Space");
  await expect(style).toBeChecked();
  expect(await settings.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(cpu).toBeChecked();
  await automatic.check();
  await page.reload();
  await page.getByRole("button", { name: "Book audio settings", exact: true }).click();
  await expect(automatic).toBeChecked();
  await expect(settings.getByRole("radio", { name: "Multiple characters" })).toBeChecked();
  await expect(style).toBeChecked();
  await narrator.check();
  await expect(style).toBeChecked();
});

async function deferStyleSave(page) {
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      if (command === "book_audio_settings" && args.change?.kind === "auto_style") {
        await new Promise((resolve, reject) => {
          window.releaseStyleSave = resolve;
          window.failStyleSave = () => reject(new Error("style save failed"));
        });
      }
      return invoke(command, args, options);
    };
  });
}

test("multi-role generation waits until the book style is saved", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 620 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&emotionModel=ready");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("region", { name: "本书音频设置" });
  await settings.getByRole("radio", { name: "多角色" }).check();
  const style = settings.getByRole("switch", { name: "自动朗读风格" });
  const listen = settings.getByRole("button", { name: "分析角色并播放" });
  await expect(listen).toBeEnabled();
  await deferStyleSave(page);
  await style.click();
  await expect(style).toBeDisabled();
  await expect(style).toBeChecked();
  await expect(settings.getByRole("radio", { name: "单音色旁白" })).toBeDisabled();
  await expect(listen).toBeDisabled();
  const primary = page.locator('[data-action="chapter-audio-primary"]');
  await expect(primary).toBeDisabled();
  await page.getByRole("button", { name: "播放列表", exact: true }).click();
  const batch = page.getByRole("button", { name: "生成并连播" });
  await expect(batch).toBeDisabled();
  await page.evaluate(() => window.releaseStyleSave());
  await expect(batch).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(style).not.toBeChecked();
  await expect(listen).toBeEnabled();
  await expect(primary).toBeEnabled();
  await listen.click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({command}) => command === "listening_batch_start").map(({args}) => args.request.target))).toEqual([{kind:"multi_role_chapter"}]);
});

test("failed style saves block new production until the saved preferences are reloaded", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&emotionModel=ready");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("region", { name: "本书音频设置" });
  await settings.getByRole("radio", { name: "多角色" }).check();
  const listen = settings.getByRole("button", { name: "分析角色并播放" });
  const style = settings.getByRole("switch", { name: "自动朗读风格" });
  await expect(listen).toBeEnabled();
  await deferStyleSave(page);
  await style.click();
  await page.waitForFunction(() => !!window.failStyleSave);
  await page.evaluate(() => window.failStyleSave());
  const retry = settings.getByRole("button", { name: "重新读取" });
  await expect(retry).toBeVisible();
  await expect(listen).toBeDisabled();
  await expect(style).toBeChecked();
  await page.getByRole("button", { name: "播放列表", exact: true }).click();
  await expect(page.getByRole("button", { name: "生成并连播" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(listen).toBeEnabled();
  await expect(style).toBeEnabled();
  await expect(style).toBeChecked();
});

for (const { mode, start, runId, fixture } of [
  { mode: "单音色旁白", start: "开始听", runId: "narrator-run", fixture: "" },
  { mode: "多角色", start: "自动配音并播放", runId: "audio-run", fixture: "&analysis=1&groupSpeech=1" },
]) {
  test(`a chapter can regenerate with style without new AI analysis (${mode})`, async ({ page }) => {
    await page.goto(`/project/fixture-project?fixture=desktop&audio=1&emotionModel=ready${fixture}`);
    const open = page.getByRole("button", { name: "本书音频设置", exact: true });
    const settings = page.getByRole("region", { name: "本书音频设置" });
    await open.click();
    await settings.getByRole("radio", { name: mode }).check();
    await page.keyboard.press("Escape");
    await page.locator('[data-slot="chapter-playback-bar"]').getByRole("button", { name: start, exact: true }).click();
    await page.waitForFunction(() => !!window.fixture.audio);
    await page.evaluate(() => {
      const { run, units } = window.fixture.audio;
      for (const unit of units)
        Object.assign(unit, { status: "done", mediaId: "complete-" + unit.index, durationMs: 1000 });
      Object.assign(run, { status: "succeeded", completedUnits: units.length, currentIndex: null,
        finalDurationMs: units.length * 1000, revision: run.revision + 1 });
    });
    await open.click();
    const regenerate = settings.getByRole("button", { name: "生成新版本" });
    await expect(regenerate).toBeEnabled();
    await deferStyleSave(page);
    await settings.getByRole("switch", { name: "自动朗读风格" }).click();
    await expect(regenerate).toBeDisabled();
    await page.evaluate(() => window.releaseStyleSave());
    await expect(regenerate).toBeEnabled();
    expect(await page.evaluate(() => window.fixture.audio.run.id)).toBe(runId);
    await regenerate.click();
    await expect.poll(() => page.evaluate(() => window.fixture.calls
      .filter(({ command }) => command === "chapter_audio_start")
      .map(({ args }) => args.request.inherit_from))).toEqual(mode === "多角色" ? [runId] : [null, runId]);
    expect(await page.evaluate(() => window.fixture.calls.some(({ command }) => command === "agent_start"))).toBe(false);
  });
}

test("book audio settings show style analysis mode, hide local prepare link in llm mode, and open speech settings", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1&styleMode=llm");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("region", { name: "本书音频设置" });
  await expect(settings).toContainText("单音色旁白只用本地 Liudev");
  await expect(settings.getByRole("link", { name: "在模型中心准备 Liudev RoBERTa" })).toBeVisible();
  await expect(settings).not.toContainText("始终由 LLM 分析");
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(settings).toContainText("分析方式：始终由 LLM 分析");
  await expect(settings.getByRole("link", { name: "在模型中心准备 Liudev RoBERTa" })).toHaveCount(0);
  await settings.getByRole("button", { name: "调整分析方式", exact: true }).click();
  await expect(page.locator('[data-slot="settings-style-analysis"]')).toBeVisible();
});

test("a failed mode read offers retry without claiming a default analysis mode", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1&styleMode=llm&styleModeReadFailure");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("region", { name: "本书音频设置" });
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(settings.getByRole("alert")).toContainText("朗读语气分析方式读取失败");
  await expect(settings).not.toContainText("优先本地模型");
  await expect(settings.getByRole("link", { name: /Liudev/ })).toHaveCount(0);
  await page.evaluate(() => { window.fixture.failStyleModeRead = false; });
  await settings.getByRole("button", { name: "重试读取" }).click();
  await expect(settings).toContainText("分析方式：始终由 LLM 分析");
  await expect(settings.getByRole("alert")).toHaveCount(0);
});
