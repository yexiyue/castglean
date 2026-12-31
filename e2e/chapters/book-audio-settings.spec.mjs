import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

async function expectFullHitArea(page, button) {
  for (const width of [1280, 900, 500]) {
    await page.setViewportSize({ width, height: 720 });
    await expect.poll(() => button.evaluate((el) => {
      const {left,top,right,bottom} = el.getBoundingClientRect();
      return [left + 5, right - 5].every((x) => [top + 5, bottom - 5].every(
        (y) => el.contains(document.elementFromPoint(x,y))
      ));
    })).toBe(true);
  }
}

test("book narration settings follow chapters and survive reopening the book", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1&persistBindings=1");
  const settings = page.getByRole("button", { name: "本书音频设置", exact: true });
  await settings.hover();
  await expect(page.getByRole("tooltip")).toContainText("选择旁白音色，或切换多角色朗读。");
  await expect(settings).toHaveAccessibleDescription("选择旁白音色，或切换多角色朗读。");
  await settings.click();
  const dialog = page.getByRole("dialog", { name: "本书音频设置" });
  const style = dialog.getByRole("switch", { name: "自动朗读风格" });
  await expect(style).toBeChecked();
  await style.press("Space");
  await expect(style).not.toBeChecked();
  await style.press("Space");
  await expect(style).toBeChecked();
  await expect(dialog.getByRole("switch", { name: "自动播放下一章" })).toBeChecked();
  await expect(dialog).not.toContainText("山海之间");
  await dialog.getByRole("switch", { name: "自动播放下一章" }).click();
  await expect(dialog.getByRole("switch", { name: "自动播放下一章" })).not.toBeChecked();
  const device = dialog.getByRole("button", { name: /^合成设备/ });
  await expect(device).toContainText("自动（推荐）");
  await expect(dialog.getByRole("radio", { name: "Metal" })).toHaveCount(0);
  // A hidden WebView can suspend the animation timeline indefinitely.
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches('[data-slot="collapsible-content"]')) animation.pause();
      return animation;
    };
  });
  await device.click();
  const deviceOptions = dialog.locator('[data-slot="collapsible-content"]');
  await expect(deviceOptions).toBeVisible();
  expect(await deviceOptions.evaluate(node => ({
    visible: node.clientHeight > 0 && node.clientHeight >= node.scrollHeight,
    opacity: getComputedStyle(node).opacity,
    animations: node.getAnimations().length,
  }))).toEqual({ visible: true, opacity: "1", animations: 0 });
  await dialog.getByRole("radio", { name: "Metal" }).check();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: /Bella/ }).last().click();
  await dialog.getByText("应用到本书").click();
  await dialog.getByRole("radio", { name: "多角色" }).check();
  await expect(style).toBeChecked();
  await expect(page.getByRole("button", {name:"分析角色并播放",exact:true})).toHaveCount(1);
  await expect(style).toHaveAccessibleDescription(/按章节分析标注的语气.*保持原声/);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await settings.click();
  await expect(dialog.getByRole("radio", { name: "多角色" })).toBeChecked();
  await expect(device).toContainText("Metal");
  await device.click();
  await expect(dialog.getByRole("radio", { name: "Metal" })).toBeChecked();
  await page.reload();
  await settings.click();
  await expect(dialog.getByRole("switch", { name: "自动播放下一章" })).not.toBeChecked();
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-audio-guide"))).toBe("seen");
  await expect(dialog.getByRole("radio", { name: "多角色" })).toBeChecked();
  await expect(style).toBeChecked();
  await dialog.getByRole("radio", { name: "单音色旁白" }).check();
  await expect(style).toBeChecked();
  await expect(dialog.getByRole("combobox")).toContainText("Bella");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "开始听", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.find(c => c.command === "chapter_audio_start")?.args.input))
    .toEqual({ mode: "narrator", device: "metal" });
});

test("an unsupported narrator does not offer a pointless tone download", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await expect(settings.getByRole("switch", { name: "自动朗读风格" })).toHaveAccessibleDescription(/不支持自动语气/);
  await expect(settings.getByRole("link", { name: "模型中心" })).toHaveCount(0);
});

test("automatic style links to the shared model center without starting downloads or analysis", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1&traits&styleNarrator");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  const style = settings.getByRole("switch", { name: "自动朗读风格" });
  const prepare = settings.getByRole("link", { name: "模型中心" });
  await expect(style).toBeChecked();
  await expect(style).toHaveAccessibleDescription(/本地模型未就绪.*不调用 LLM/);
  await expect(prepare).toBeVisible();
  await expect(prepare).toHaveAttribute("href", /model=emotion.*roberta/);
  await expect(settings.getByRole("button", { name: "调整分析方式" })).toHaveCount(0);
  await settings.getByText("自动朗读风格", { exact: true }).click();
  await expect(style).not.toBeChecked();
  await expect(style).toHaveAccessibleDescription(/已关闭.*保持原声/);
  await expect(prepare).toHaveCount(0);
  await settings.getByText("自动朗读风格", { exact: true }).click();
  await expect(style).toBeChecked();
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(style).toBeChecked();
  await expect(settings).toContainText("分析方式：LLM 分析");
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

test("first-use help and activation share a keyboard target and preserve narration", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=en&theme=dark");
  const settings = page.getByRole("button", { name: "Book audio settings", exact: true });
  await page.keyboard.press("Tab");
  await settings.focus();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("Choose a narrator or switch to multiple characters.");
  expect(await page.evaluate(() => sessionStorage.getItem("fixture-audio-guide"))).toBeNull();
  await settings.press("Enter");
  const panel = page.getByRole("dialog", { name: "Book audio settings" });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", {name: "Book audio settings"})).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(settings).toBeFocused();
  await page.reload();
  await expect(page.getByRole("button", { name: "Start listening" })).toBeEnabled();
  await settings.hover();
  await expect(tooltip).toHaveText("Book audio settings");
});

test("the audio settings button is fully clickable before and after track expansion", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const settings = page.getByRole("button", { name: "本书音频设置", exact: true });
  await expectFullHitArea(page,settings);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "开始听", exact: true }).click();
  const toggle = page.getByRole("button", { name: "更多播放与制作操作", exact: true });
  await toggle.click();
  await expect(page.locator('[data-slot="audio-track-scroll"]')).toBeVisible();
  await expectFullHitArea(page,settings);
  await settings.click({position: {x:22,y:5}});
  await expect(page.getByRole("dialog", { name: "本书音频设置" })).toBeVisible();
});

test("an open book follows host mode changes while keeping its device override", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&platform=windows&locale=en&theme=dark&emotionModel=ready&styleNarrator");
  await page.setViewportSize({ width: 900, height: 720 });
  await page.getByRole("button", { name: "Book audio settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Book audio settings" });
  const automatic = settings.getByRole("radio", { name: "Automatic (recommended)", exact: true });
  const cpu = settings.getByRole("radio", { name: "CPU", exact: true });
  const narrator = settings.getByRole("radio", { name: "Single narrator" });
  const style = settings.getByRole("switch", { name: "Automatic narration style" });
  await expect(style).toBeChecked();
  await expect(style).toHaveAccessibleDescription(/Liudev RoBERTa is downloaded.*No LLM is used/);
  await page.evaluate(() => window.fixture.changeBookAudio("other", { kind: "auto_style", value: false }));
  await expect(style).toBeChecked();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "auto_style", value: false }));
  await expect(style).not.toBeChecked();
  await expect(style).toHaveAccessibleDescription(/Automatic narration style is off/);
  await style.click();
  await expect(style).toBeChecked();
  await expect(settings.getByRole("link", { name: /Liudev RoBERTa/ })).toHaveCount(0);
  await style.click();
  await expect(style).not.toBeChecked();
  await settings.getByRole("button", { name: /^Synthesis device/ }).click();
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
  await settings.getByRole("button", { name: /^Synthesis device/ }).click();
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
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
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
  await page.keyboard.press("Escape");
  await expect(primary).toBeDisabled();
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  await expect(listen).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "连播队列", exact: true }).click();
  const batch = page.getByRole("button", { name: "生成并连播" });
  await expect(batch).toBeDisabled();
  await page.evaluate(() => window.releaseStyleSave());
  await expect(batch).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", {name:"连播队列",exact:true})).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.getByRole("button", {name:"本书音频设置",exact:true}).click();
  await expect(style).not.toBeChecked();
  await expect(listen).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(primary).toBeEnabled();
  await primary.click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(({command}) => command === "listening_batch_start").map(({args}) => args.request.target))).toEqual([{kind:"multi_role_chapter"}]);
});

test("failed style saves block new production until the saved preferences are reloaded", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&emotionModel=ready");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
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
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "连播队列", exact: true }).click();
  await expect(page.getByRole("button", { name: "生成并连播" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.locator('[data-action="book-audio-settings"]').click();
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
    const settings = page.getByRole("dialog", { name: "本书音频设置" });
    await open.click();
    await settings.getByRole("radio", { name: mode }).check();
    await page.keyboard.press("Escape");
    await page.locator('[data-slot="chapter-playback-bar"]').getByRole("button", { name: start, exact: true }).click();
    await page.waitForFunction(() => !!window.fixture.audio);
    await page.evaluate(() => {
      const { run, units } = window.fixture.audio;
      for (const unit of units)
        Object.assign(unit, { status: "done", mediaId: "complete-" + unit.index, durationMs: 1000 });
      Object.assign(run, { status: "succeeded", adoption:"adopted", completedUnits: units.length, currentIndex: null,
        finalDurationMs: units.length * 1000, revision: run.revision + 1 });
    });
    await open.click();
    const regenerate = settings.getByRole("button", { name: "生成新版本" });
    await expect(regenerate).toBeEnabled();
    if (mode === "多角色") {
      await expect(settings.getByRole("button", { name: /^(播放多角色版|正在播放|继续播放)$/ })).toHaveCount(0);
      // The fixture has no native media protocol, so playback can already be in recovery.
      await page.keyboard.press("Escape");
      const transport = page.locator('[data-slot="chapter-playback-bar"]');
      await expect(transport.getByRole("button", { name: /^(播放整章|继续播放|暂停|重试播放)$/ })).toBeEnabled();
      await open.click();
    }
    await expect(settings.getByText(/^当前版本使用/)).toHaveCount(0);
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
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1&styleMode=llm&styleNarrator");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await expect(settings).toContainText("本地模型未就绪");
  await expect(settings.getByRole("link", { name: "模型中心" })).toBeVisible();
  await expect(settings).not.toContainText("LLM 分析");
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(settings).toContainText("分析方式：LLM 分析");
  await expect(settings.getByRole("link", { name: "模型中心" })).toHaveCount(0);
  await settings.getByRole("button", { name: "调整分析方式", exact: true }).click();
  await expect(page.locator('[data-slot="settings-style-analysis"]')).toBeVisible();
});

test("a failed mode read offers retry without claiming a default analysis mode", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&emotionModel=1&styleMode=llm&styleModeReadFailure");
  await page.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await settings.getByRole("radio", { name: "多角色" }).check();
  await expect(settings.getByRole("alert")).toContainText("朗读语气分析方式读取失败");
  await expect(settings).not.toContainText("分析方式：");
  await expect(settings.getByRole("link", { name: /Liudev/ })).toHaveCount(0);
  await page.evaluate(() => { window.fixture.failStyleModeRead = false; });
  await settings.getByRole("button", { name: "重试读取" }).click();
  await expect(settings).toContainText("分析方式：LLM 分析");
  await expect(settings.getByRole("alert")).toHaveCount(0);
});

for (const language of ["zh", "en"]) {
  test("book audio settings fit small windows and preserve drafts in " + language, async ({ page }) => {
    const en = language === "en";
    const name = en ? "Book audio settings" : "本书音频设置";
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=" + language + (en ? "&theme=dark" : ""));
    const settings = page.getByRole("button", { name, exact: true });
    const panel = page.getByRole("dialog", { name, exact: true });
    const draft = page.getByRole("textbox", {name: en ? "Project question or additional details" : "工程问题或补充说明"});
    await openRightView(page, "assistant");
    await draft.fill("先看声音");
    await settings.press("Enter");
    await expect(panel.getByRole("heading", { name, exact: true })).toBeFocused();
    await expect(draft).toBeHidden();
    const ahead = panel.getByRole("radiogroup",{ name: en ? "Chapters to generate ahead" : "提前生成章数" });
    for (const width of [1280, 1024, 840, 768, 640, 380, 1280]) {
      await page.setViewportSize({width, height: 620});
      await expect(panel).toBeVisible();
      await expect.poll(() => panel.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth)).toBe(true);
      await ahead.scrollIntoViewIfNeeded();
      await expect(ahead).toBeInViewport({ratio:0.95});
      await expect(ahead.getByRole("radio",{ name: en ? "Custom" : "自定义" })).toBeInViewport();
    }
    await page.keyboard.press("Escape");
    await expect(settings).toBeFocused();
    await expect(draft).toHaveValue("先看声音");
    await expect(draft).toBeVisible();
    await settings.click();
    await panel.getByRole("button", {name: en ? "Close":"关闭",exact:true}).click();
    await expect(panel).toBeHidden();
    await expect(draft).toHaveValue("先看声音");
    expect(await page.evaluate(() => window.fixture.calls.some(({command}) =>
      ["agent_start","chapter_audio_start","listening_batch_start"].includes(command)
    ))).toBe(false);
  });
}

test("book narrator commits clone and model together and cancels drafts", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1&persistBindings=1&voiceAudition=1");
  const open = page.getByRole("button", {name:"本书音频设置",exact:true});
  await open.click();
  const dialog=page.getByRole("dialog");
  const voices=dialog.getByRole("combobox",{name:"选择音色"});
  await voices.click();
  await page.getByRole("option",{name:/山风/}).click();
  const model=dialog.getByRole("combobox",{name:"朗读模型"});
  await model.selectOption("kokoro/other");
  await dialog.getByText("取消",{exact:true}).click();
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(0);
  await voices.click();
  await page.getByRole("option",{name:/山风/}).click();
  await model.selectOption("kokoro/other");
  await dialog.getByRole("button",{name:"生成试听",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.find(c=>c.command==="start_voice_job")?.args.request)).toMatchObject({
    kind:"audition",voice:{kind:"library",id:"fixture-voice"},model:"other"
  });
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(0);
  await dialog.getByText("应用到本书").click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.narratorBinding)).toMatchObject({
    voice:{kind:"library",id:"fixture-voice"}, cloneRoute:{backend:"kokoro",model:"other"}
  });
  await expect(model).toHaveValue("kokoro/other");
  await dialog.getByRole("radio",{name:"多角色"}).check();
  await expect(voices).toContainText("山风");
  await expect(model).toHaveValue("kokoro/other");
  await page.reload();
  await open.click();
  await expect(model).toHaveValue("kokoro/other");
});

test("an unavailable clone cannot submit a voice-only binding", async ({page})=>{
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await page.getByRole("button",{name:"本书音频设置",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("combobox",{name:"选择音色"}).click();
  await page.getByRole("option",{name:/山风/}).click();
  await expect(dialog.getByText("应用到本书")).toBeDisabled();
  await expect(dialog.getByRole("button",{name:"生成试听",exact:true})).toBeDisabled();
  await expect(dialog.getByText(/请在模型中心准备/)).toBeVisible();
  await expect(dialog.getByRole("button",{name:"听参考录音"})).toBeEnabled();
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(0);
});

test("book and character settings share one confirmed model and emotion selection", async ({page}) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1&persistBindings=1&voiceAudition=1&multiReference&theme=dark");
  await page.getByRole("button",{name:"本书音频设置",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("combobox",{name:"选择音色"}).click();
  await page.getByRole("option",{name:/山风/}).click();
  const model=dialog.getByRole("combobox",{name:"朗读模型"});
  await expect(model).toHaveCount(1);
  await model.selectOption("kokoro/other");
  const toggle=dialog.getByRole("checkbox",{name:/按情绪切换参考版本/});
  await toggle.check();
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(0);
  await dialog.getByRole("button",{name:"确认模型与版本"}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.narratorBinding?.cloneRoute)).toMatchObject({
    model:"other",versions:{revision:4,mappings:[{cue:"anger",version:"b".repeat(64)}]}
  });
  await expect(toggle).toBeChecked();
  await expect(dialog.getByRole("button",{name:"确认模型与版本"})).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button",{name:"工程角色",exact:true}).click();
  await expect(page.getByRole("checkbox",{name:/按情绪切换参考版本/})).toBeChecked();
  await expect(page.getByRole("combobox",{name:"朗读模型"})).toHaveValue("kokoro/other");
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(1);
});

test("preview and confirm the same replacement recording without changing the old binding", async ({page}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1&persistBindings=1&voiceAudition=1&multiReference&alternateDefault");
  await page.getByRole("button",{name:"本书音频设置",exact:true}).click();
  const dialog=page.getByRole("dialog");
  await dialog.getByRole("combobox",{name:"选择音色"}).click();
  await page.getByRole("option",{name:/山风/}).click();
  await dialog.getByRole("combobox",{name:"朗读模型"}).selectOption("kokoro/other");
  await dialog.getByRole("button",{name:"生成试听",exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.calls.find(c=>c.command==="start_voice_job")?.args.request)).toMatchObject({
    model:"other",voice:{kind:"library",version:"b".repeat(64)}
  });
  expect(await page.evaluate(()=>window.fixture.bindingWrites)).toBe(0);
  await dialog.getByRole("button",{name:"确认模型与版本"}).click();
  await expect.poll(()=>page.evaluate(()=>window.fixture.narratorBinding?.cloneRoute?.versions)).toMatchObject({
    default_version:"b".repeat(64),mappings:[]
  });
});
