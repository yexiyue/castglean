import { expect, test } from "@playwright/test";
import { openRightView } from "../chapter-task.mjs";

const analysisUrl = "/project/fixture-project?fixture=desktop&analysis=1&groupSpeech=1";
const audioUrl = "/project/fixture-project?fixture=desktop&analysis=1&groupSpeech=1&audio=1";

async function openNarratorBook(page, url) {
  await page.addInitScript(() => {
    const key = "fixture-book-audio-fixture-project";
    if (!sessionStorage.getItem(key)) {
      sessionStorage.setItem(key, JSON.stringify({mode:"narrator",voice:null,device:null,autoStyle:true}));
    }
  });
  await page.goto(url);
}

async function selectFirstChars(locator, count = 2) {
  await locator.evaluate((element, len) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const trimmed = node.data.trim();
      if (trimmed.length >= len) {
        const start = node.data.indexOf(trimmed);
        getSelection().setBaseAndExtent(node, start, node, start + len);
        return;
      }
    }
    throw new Error("fixture selection not found");
  }, count);
}

async function finishCurrentAudio(page) {
  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    for (const unit of units) {
      Object.assign(unit, {
        status: "done",
        mediaId: `${run.id}-unit-${unit.index}`,
        durationMs: 1000,
      });
    }
    Object.assign(run, {
      status: "succeeded",
      stage: "completed",
      completedUnits: units.length,
      currentIndex: null,
      finalMediaId: `${run.id}-final`,
      finalDurationMs: units.length * 1000,
      revision: run.revision + 1,
    });
  });
  await page.evaluate(() => window.fixture.emitAudioUpdate());
}

for (const en of [false, true]) {
  test(`manual emotion entries are removed and inspector saves controlled narration tone (${en ? "en" : "zh"})`, async ({ page }, testInfo) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`${analysisUrl}${en ? "&locale=en&theme=dark" : "&theme=light"}`);

    const segment = page.locator("[data-segment-id]").nth(1);
    await segment.hover();
    const segToolbar = page.locator('[data-source-actions="segment"]');
    await expect(segToolbar).toBeVisible();
    await expect(segToolbar.getByRole("button", { name: en ? "Analyze emotion" : "分析情绪" })).toHaveCount(0);

    await selectFirstChars(segment, 2);
    const selToolbar = page.locator('[data-source-actions="selection"]');
    await expect(selToolbar).toBeVisible();
    await expect(selToolbar.getByRole("button", { name: en ? "Analyze emotion" : "分析情绪" })).toHaveCount(0);

    await openRightView(page, "assistant");
    const composer = page.getByRole("textbox", {
      name: en ? "Project question or additional details" : "工程问题或补充说明",
    });
    await composer.fill("/");
    const menu = page.getByRole("listbox", {
      name: en ? "Assistant commands" : "助手命令",
    });
    await expect(menu.getByRole("option")).not.toContainText([/\/emotion$/]);
    await composer.press("Escape");

    await openRightView(page, "inspector");
    await segment.click();
    const select = page.getByLabel(en ? "Narration tone" : "朗读语气", { exact: true });
    await expect(select).toBeVisible();
    await expect(select).toHaveValue("auto");
    await expect(select.locator("option")).toHaveText(
      en
        ? ["Automatic", "Plain", "Happy", "Warm", "Angry", "Sad", "Tense", "Surprised"]
        : ["自动", "平实", "开心", "温柔", "生气", "难过", "紧张", "惊讶"],
    );

    await select.selectOption("anger");
    await expect(select).toHaveValue("anger");
    await expect.poll(() =>
      page.evaluate(() =>
        window.fixture.calls
          .filter((call) => call.command === "set_chapter_narration_style")
          .map((call) => call.args.cue),
      ),
    ).toEqual(["anger"]);

    await page.screenshot({ path: testInfo.outputPath(`inspector-${en ? "en" : "zh"}.png`), animations: "disabled" });

    await page.getByRole("button", { name: en ? "Next chapter" : "下一章", exact: true }).click();
    await page.getByRole("button", { name: en ? "Previous chapter" : "上一章", exact: true }).click();
    await page.locator("[data-segment-id]").nth(1).click();
    await expect(select).toHaveValue("anger");

    await page.reload();
    await page.locator("[data-segment-id]").nth(1).click();
    await expect(select).toHaveValue("anger");

    await select.selectOption("auto");
    await expect(select).toHaveValue("auto");
    await expect.poll(() =>
      page.evaluate(() =>
        window.fixture.calls
          .filter((call) => call.command === "set_chapter_narration_style")
          .at(-1)?.args.cue,
      ),
    ).toBeNull();
    expect(errors).toEqual([]);
  });
}

test("unsupported voices and save failures show honest inline feedback without hiding the control", async ({ page }) => {
  await page.goto(analysisUrl);
  await page.locator("[data-segment-id]").nth(1).click();
  const select = page.getByLabel("朗读语气", { exact: true });

  await page.evaluate(() => {
    window.fixture.unsupportedStyleVoices = ["kokoro/1.1-zh"];
    window.fixture.styleSaveDelayMs = 40;
  });
  await select.selectOption("tension");
  await expect(select).toHaveValue("tension");
  await expect(select).toBeEnabled();
  const styleGroup = select.locator("xpath=ancestor::fieldset[1]");
  await expect(styleGroup.getByRole("status")).toContainText("当前音色不支持朗读语气指令，已保存，切换支持音色后生效。");
  const statusId = await styleGroup.getByRole("status").getAttribute("id");
  expect(statusId).toBeTruthy();
  await expect(select).toHaveAttribute("aria-describedby", statusId);

  await page.evaluate(() => {
    window.fixture.unsupportedStyleVoices = [];
    window.fixture.styleSaveDelayMs = 0;
    window.fixture.failStyleSave = true;
  });
  await select.selectOption("joy");
  await expect(styleGroup.getByRole("alert")).toContainText("朗读语气保存失败，请重试。");
  const alertId = await styleGroup.getByRole("alert").getAttribute("id");
  expect(alertId).toBeTruthy();
  await expect(select).toHaveAttribute("aria-invalid", "true");
  await expect(select).toHaveAttribute("aria-describedby", alertId);
  await expect(select).toHaveValue("tension");
  await expect(select).toBeEnabled();

  // Transient read failure triggered by an external refresh preserves known overrides.
  await page.evaluate(() => {
    window.fixture.failStyleRead = true;
    return window.fixture.emitStyleChanged("fixture-project", "chapter-0");
  });
  await expect(select).toHaveValue("tension");
});

for (const en of [false, true]) {
  test(`changing tone on adopted audio triggers auto-redo, shows frozen unit styles, and supports undo (${en ? "en" : "zh"})`, async ({ page }) => {
    await page.setViewportSize({ width: 1024, height: 680 });
    await openNarratorBook(page, `${audioUrl}${en ? "&locale=en&theme=dark" : "&theme=light"}`);

    await page.evaluate(() => {
      window.fixture.unitStyles = { 0: { cue: "joy", source: "auto" } };
    });

    await page.getByRole("button", { name: en ? "Start listening" : "开始听", exact: true }).click();
    await page.waitForFunction(() => !!window.fixture.audio);

    // Finish initial run so it becomes the complete adopted recording.
    await finishCurrentAudio(page);
    const moreOptions = page.getByRole("button", {
      name: en ? "More playback and production options" : "更多播放与制作操作",
      exact: true,
    });
    await expect(moreOptions).toBeVisible();

    // Change tone on adopted audio: automatically starts partial redo.
    await page.locator("[data-segment-id]").nth(1).click();
    const select = page.getByLabel(en ? "Narration tone" : "朗读语气", { exact: true });
    const styleGroup = select.locator("xpath=ancestor::fieldset[1]");
    await select.selectOption("anger");
    await expect(styleGroup.getByRole("status")).toContainText(
      en ? "Saved. Redoing affected clips automatically." : "已保存，正在自动重录受影响片段。",
    );
    await expect.poll(() =>
      page.evaluate(() => ({
        id: window.fixture.audio.run.id,
        kind: window.fixture.audio.run.kind,
        parentRunId: window.fixture.audio.run.parentRunId,
      })),
    ).toEqual({ id: "redo-1", kind: "redo", parentRunId: "narrator-run" });

    // While redo is active, editing another segment saves and reports busy without starting a second run.
    await page.locator("[data-segment-id]").nth(2).click();
    await select.selectOption("warmth");
    await expect(styleGroup.getByRole("status")).toContainText(
      en ? "Saved. Takes effect after the current generation finishes." : "已保存，当前生成任务完成后生效。",
    );
    expect(await page.evaluate(() => window.fixture.audio.run.id)).toBe("redo-1");

    // Complete redo run -> auto-adopted, shows frozen style and undo action.
    await finishCurrentAudio(page);
    await page.locator("[data-segment-id]").nth(1).click();
    await expect(page.getByText(en ? "Angry (selected)" : "生气（已指定）")).toBeVisible();
    const undo = page.getByRole("button", { name: en ? "Undo last retake" : "撤销上次重读", exact: true });
    await expect(undo).toBeVisible();

    // Track clip tooltip shows frozen style for both auto and explicit units.
    await moreOptions.click();
    const clips = page.locator('[data-slot="audio-track-scroll"] button[aria-pressed]');
    await clips.nth(0).hover();
    await expect(page.locator('[data-slot="audio-clip-tooltip"][data-open]')).toContainText(
      en ? "Happy (automatic)" : "开心（自动）",
    );
    await clips.nth(1).hover();
    await expect(page.locator('[data-slot="audio-clip-tooltip"][data-open]')).toContainText(
      en ? "Angry (selected)" : "生气（已指定）",
    );

    // Undo restores the parent run.
    await undo.click();
    await expect.poll(() => page.evaluate(() => window.fixture.audio.run.id)).toBe("narrator-run");
  });
}

test("host style-change events from the assistant refresh the open inspector", async ({ page }) => {
  await openNarratorBook(page, analysisUrl);
  const segment = page.locator("[data-segment-id]").nth(1);
  await segment.click();
  const select = page.getByLabel("朗读语气", { exact: true });
  await expect(select).toHaveValue("auto");

  // First save once to discover the exact inspected segment range, then clear and simulate an external host change.
  await select.selectOption("joy");
  await expect(select).toHaveValue("joy");
  const range = await page.evaluate(() =>
    window.fixture.calls
      .filter((call) => call.command === "set_chapter_narration_style")
      .at(-1).args.range,
  );
  await select.selectOption("auto");
  await expect(select).toHaveValue("auto");

  await page.evaluate(async (targetRange) => {
    await window.__TAURI_INTERNALS__.invoke("set_chapter_narration_style", {
      projectId: "fixture-project",
      chapterId: "chapter-0",
      range: targetRange,
      cue: "sadness",
      mode: "narrator",
    });
  }, range);
  await expect(select).toHaveValue("sadness");
});

test("analyzed segment cues show in hover toolbar and inspector auto option, with unsupported voice hint", async ({ page }, testInfo) => {
  await openNarratorBook(page, `${analysisUrl}&analyzedCues=1`);
  // Hover the narration segment with analyzed cue "warmth" (index 1).
  const warmthSegment = page.locator("[data-segment-id]").nth(1);
  await warmthSegment.hover();
  const toolbar = page.locator('[data-source-actions="segment"]');
  await expect(toolbar).toBeVisible();
  await expect(toolbar.locator('[data-slot="segment-cue"]')).toHaveText("温柔");

  // Single narrator mode never treats a multi-role cue as its automatic direction.
  await warmthSegment.click();
  const select = page.getByLabel("朗读语气", { exact: true });
  await expect(select.locator('option[value="auto"]')).toHaveText("自动");
  await expect(page.getByText("多角色分析语气为“温柔”。")).toBeVisible();
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" }));
  await page.reload();
  // Bind Kokoro (unsupported for style instructions) to narrator and inspect segment 1.
  await page.evaluate(() => {
    window.fixture.castBindings = [{
      target: { kind: "narrator" },
      voice: { kind: "preset", backend: "kokoro", model: "kokoro", voice: "af_heart" },
      validity: "valid",
      revision: 1,
    }];
  });
  await warmthSegment.click();
  await expect(select).toBeEnabled();
  await expect(select).toHaveValue("auto");
  await expect(select.locator('option[value="auto"]')).toHaveText("自动（温柔）");
  const styleGroup = select.locator("xpath=ancestor::fieldset[1]");
  await expect(styleGroup.getByRole("status")).toContainText(
    "当前音色不支持朗读语气指令，切换支持音色后生效。",
  );

  await page.screenshot({ path: testInfo.outputPath("analysis-before-audio.png"), animations: "disabled" });
  await select.selectOption("plain");
  await expect(select).toHaveValue("plain");
  await expect(styleGroup.getByRole("status")).toContainText("当前音色不支持朗读语气指令");

  // Explicit override updates hover toolbar cue immediately.
  await select.selectOption("tension");
  await expect(select).toHaveValue("tension");
  await page.locator("[data-segment-id]").nth(4).hover();
  await expect(toolbar.locator('[data-slot="segment-cue"]')).toHaveText("开心");
  await warmthSegment.hover();
  await expect(toolbar.locator('[data-slot="segment-cue"]')).toHaveText("紧张");
});

test("manual tone shows the frozen clone version and plain restores the bound default", async ({ page }) => {
  await page.goto(analysisUrl + "&analyzedCues=1&multiReference&library=library");
  await page.evaluate(() => window.fixture.changeBookAudio("fixture-project", { kind: "mode", value: "multi_role" }));
  await page.reload();
  await page.evaluate(() => {
    window.fixture.castBindings = [{
      target: { kind: "narrator" },
      voice: { kind: "library", id: "fixture-voice" },
      validity: "valid",
      revision: 1,
      cloneRoute: {
        backend: "voxcpm", model: "2b-q8_0", revision: "fixture", fingerprint: "a".repeat(64),
        versions: {
          revision: 2, default_version: "a".repeat(64),
          mappings: [{ cue: "warmth", version: "b".repeat(64) }],
        },
      },
    }];
  });
  await page.locator("[data-segment-id]").nth(1).click();
  const select = page.getByLabel("朗读语气", { exact: true });
  const summary = page.getByTestId("chapter-reference-selection");
  await expect(summary).toContainText("情绪版本「激动」");
  await select.selectOption("plain");
  await expect(summary).toContainText("绑定的默认版本「原始旁白」");
  await select.selectOption("anger");
  await expect(summary).toContainText("绑定的默认版本「原始旁白」");
  await select.selectOption("warmth");
  await expect(summary).toContainText("情绪版本「激动」");
  await expect(page.getByText(/当前音色不支持朗读语气指令/)).toHaveCount(0);
});
