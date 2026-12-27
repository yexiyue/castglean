import { expect, test } from "@playwright/test";

test("setup saves before opening clone mode, retry is safe", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1");
  await page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /开始使用/ })
    .click();
  await page.evaluate(() => {
    window.fixture.failCompletion = true;
  });
  await page.getByRole("button", { name: "创建自己的声音" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "未能保存初始设置" }),
  ).toBeVisible();
  await page.evaluate(() => {
    window.fixture.failCompletion = false;
  });
  await page.getByRole("button", { name: "创建自己的声音" }).click();
  await expect(page.getByRole("tab", { name: "音色克隆" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "start_voice_recording"),
    ),
  ).toBe(false);
});

test("setup opens the official catalog without a download", async ({
  page,
}) => {
  await page.goto("/?fixture=desktop&empty=1");
  await page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /开始使用/ })
    .click();
  await page.getByRole("button", { name: "获取官方音色" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(/catalog/);
});

test("clone protects transcript on replacement, edit and undo", async ({
  page,
}) => {
  await page.setViewportSize({ width: 730, height: 640 });
  await page.goto(
    "/voices/new?fixture=desktop&entry=setup&theme=dark&asrMissing",
  );
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.getByLabel("准确转写").fill("第一条的手工文字");
  await page.getByRole("checkbox", { name: /我有权/ }).check();
  await page.getByRole("button", { name: "更换音频" }).click();
  await expect(page.getByLabel("准确转写")).toHaveValue("");
  await expect(
    page.getByRole("checkbox", { name: /我有权/ }),
  ).not.toBeChecked();
  await page.getByRole("button", { name: "沿用上一段文字" }).click();
  await expect(page.getByLabel("准确转写")).toHaveValue("第一条的手工文字");
  await page.getByText("精细剪辑与音量").click();
  await page.getByRole("button", { name: "去首尾静音" }).click();
  await page.getByRole("button", { name: "应用到参考录音" }).click();
  await expect(page.getByText("Clip.wav", { exact: true })).toBeVisible();
  const edit = await page.evaluate(
    () =>
      window.fixture.calls.find((c) => c.command === "edit_voice_clip").args
        .edit,
  );
  expect(edit).toMatchObject({ start: 1600, end: 65600 });
  await page.getByRole("button", { name: "恢复原始录音" }).click();
  await expect(page.getByText("sample-2.wav", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "describe_voice_reference_audio")
        .every((c) => c.args.allowOnline === false),
    ),
  ).toBe(true);
});

test("microphone prompt, pause, resume, finish and review", async ({
  page,
}) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.getByRole("button", { name: "麦克风录音" }).click();
  await page.getByLabel("朗读内容").fill("一段自选的录音文稿");
  await page.getByRole("button", { name: "开始录音" }).click();
  await page
    .getByRole("button", { name: "暂停录音" })
    .click({ timeout: 10000 });
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "音色中心" })
    .click();
  await expect(page.getByText(/请先结束或放弃录音/)).toBeVisible();
  await expect(page.getByRole("tab", { name: "文字设计" })).toBeDisabled();
  await page.getByRole("button", { name: "继续录音" }).click();
  await page.getByRole("button", { name: "结束录音" }).click();
  await expect(page.getByText("Microphone.wav", { exact: true })).toBeVisible();
  await expect(page.getByLabel("准确转写")).toHaveValue("一段自选的录音文稿");
  await expect(
    page.getByRole("button", { name: "继续试听与保存" }),
  ).toBeDisabled();
});

test("mixed batch keeps edits on switch and offers retry for failed files", async ({
  page,
}) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.evaluate(() => {
    window.fixture.mixedClips = true;
  });
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await expect(page.getByText(/bad.wav.*格式不支持/)).toBeVisible();
  await expect(page.getByText(/large.wav.*超出导入限制/)).toBeVisible();
  await page.getByLabel("准确转写").fill("上一段");
  await expect(page.getByRole("button", { name: "重新选择文件" })).toHaveCount(2);
  await page.getByRole("button", { name: "切换录音" }).click();
  await expect(page.getByText("second.wav", { exact: true })).toBeVisible();
  await expect(page.getByLabel("准确转写")).toHaveValue("");
  await page.getByRole("button", { name: "切换录音" }).click();
  await expect(page.getByLabel("准确转写")).toHaveValue("上一段");
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some(
        (c) =>
          c.command === "discard_voice_reference_audio" &&
          c.args.audio === "staged-audio-1",
      ),
    ),
  ).toBeFalsy();
  await page.evaluate(() => { window.fixture.mixedClips = false; });
  await page.getByRole("button", { name: "重新选择文件" }).first().click();
  await expect(page.getByText("sample-2.wav", {exact:true})).toBeVisible();
  await expect(page.getByLabel("准确转写")).toHaveValue("上一段");
});

test("automatic local description and online consent are independent", async ({
  page,
}) => {
  await page.goto(
    "/voices/new?fixture=desktop&entry=setup&voiceLlm&llmFixture",
  );
  await page.getByRole("button", { name: "选择参考音频" }).click();
  const calls = () =>
    page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "describe_voice_reference_audio")
        .map((c) => c.args.allowOnline),
    );
  await expect.poll(calls).toEqual([false]);
  await page.getByLabel("准确转写").fill("甲".repeat(119) + "🌳不会发送");
  await page.getByText("声音特征与描述选项").click();
  const consent = page.getByRole("checkbox", { name: /允许点击/ });
  await consent.check();
  await page.getByRole("button", { name: /生成描述/ }).click();
  await expect.poll(calls).toEqual([false, true]);
  expect(
    await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "describe_voice_reference_audio")
        .map((c) => c.args.transcript),
    ),
  ).toEqual([null, "甲".repeat(119) + "🌳"]);
  await page.getByRole("button", { name: "更换音频" }).click();
  await expect(consent).not.toBeChecked();
});

test("a late transcript never overwrites a manual correction", async ({
  page,
}) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrReady");
  await page.evaluate(() => {
    window.fixture.delayAsr = true;
  });
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.waitForFunction(() => !!window.fixture.completeAsr);
  await page.getByLabel("准确转写").fill("人工核对过的文字");
  await page.evaluate(() => window.fixture.completeAsr());
  await expect(page.getByText("识别结果与当前文字不同")).toBeVisible();
  const changes = page.locator('[data-slot="transcript-difference"]');
  await expect(changes.locator("del")).toContainText("人工核对");
  await expect(changes.locator("ins")).not.toBeEmpty();
  await expect(page.getByLabel("准确转写")).toHaveValue("人工核对过的文字");
  await page.getByRole("button", { name: "移除参考音频" }).click();
  await page.evaluate(() => {
    window.fixture.delayAsr = false;
  });
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await expect(page.getByLabel("准确转写")).toHaveValue("自动识别的参考文本");
  await expect(
    page.getByRole("checkbox", { name: /我有权/ }),
  ).not.toBeChecked();
});

test("unavailable input and disconnection allow recovery", async ({ page }) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.getByRole("button", { name: "麦克风录音" }).click();
  await page.evaluate(() => {
    window.fixture.micUnavailable = true;
  });
  await page.getByRole("button", { name: "开始录音" }).click();
  await expect(page.getByText(/无法使用麦克风/)).toBeVisible({
    timeout: 12000,
  });
  await page.evaluate(() => {
    window.fixture.micUnavailable = false;
    window.fixture.micDisconnected = true;
  });
  await page.getByRole("button", { name: "开始录音" }).click();
  await expect(page.getByText(/设备已断开/)).toBeVisible({ timeout: 12000 });
  await expect(page.getByText("Microphone.wav", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "end_voice_recording")
        .map((c) => c.args.keep),
    ),
  ).toEqual([true]);
});

for (const en of [true, false]) {
  test(
    "clone form fits narrow window " + (en ? "en dark" : "zh light"),
    async ({ page }, info) => {
      await page.setViewportSize({ width: 730, height: 620 });
      await page.goto(
        "/voices/new?fixture=desktop&asrMissing&entry=setup" +
          (en ? "&locale=en&theme=dark" : ""),
      );
      if (en) {
        await page
          .getByRole("button", { name: "Choose reference audio" })
          .waitFor();
        await page.evaluate(() => {
          window.fixture.clipReport = {
            frames: 640000,
            active_frames: 430000,
            trim: [16000, 590000],
            suggestions: [
              [32000, 160000],
              [352000, 480000],
            ],
          };
        });
      }
      await page
        .getByRole("button", {
          name: en ? "Choose reference audio" : "选择参考音频",
        })
        .click();
      const editor = page.getByText(en ? "Fine editing and volume" : "精细剪辑与音量");
      await expect(editor).toBeVisible();
      await expect(page.locator("svg[data-resolution]")).toBeHidden();
      await editor.press("Enter");
      await expect(
        page.getByRole("checkbox", {
          name: en ? "Normalize volume" : "音量标准化",
        }),
      ).toBeVisible();
      const slider = page.getByRole("slider", {
        name: en ? "Start" : "起点",
        exact: true,
      });
      await slider.focus();
      await page.keyboard.press("ArrowRight");
      expect(await slider.inputValue()).toBe("1");
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      if (en) {
        const clips = page
          .getByRole("group", { name: "Suggest clip" })
          .getByRole("button");
        await expect(clips).toHaveCount(2);
        await clips.nth(1).press("Enter");
        await expect(clips.nth(1)).toHaveAttribute("aria-pressed", "true");
      }
      await page.screenshot({ path: info.outputPath("clone.png") });
    },
  );
}

test("cancelled selection releases a late host result and keeps the previous source", async ({
  page,
}) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.getByLabel("准确转写").fill("原来手写的内容");
  await page.evaluate(() => {
    window.fixture.holdPicker = true;
  });
  await page.getByRole("button", { name: "更换音频" }).click();
  await page.waitForFunction(() => !!window.fixture.finishPicker);
  await page.getByRole("button", { name: "取消导入" }).click();
  const keys = await page.evaluate(() =>
    window.fixture.calls
      .filter((c) =>
        [
          "pick_voice_reference_audio",
          "cancel_voice_reference_import",
        ].includes(c.command),
      )
      .map((c) => c.args.key),
  );
  expect(keys).toHaveLength(3);
  expect(keys[0]).toBeTruthy();
  expect(keys[0]).not.toBe(keys[1]);
  expect(keys[2]).toBe(keys[1]);
  await page.evaluate(() => window.fixture.finishPicker());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.fixture.calls.some(
          (c) =>
            c.command === "discard_voice_reference_audio" &&
            c.args.audio === "staged-audio-2",
        ),
      ),
    )
    .toBe(true);
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
  await expect(page.getByLabel("准确转写")).toHaveValue("原来手写的内容");
});

test("switching the source ignores earlier speech recognition", async ({
  page,
}) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrReady");
  await page.evaluate(() => {
    window.fixture.delayAsr = true;
  });
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.waitForFunction(() => !!window.fixture.completeAsr);
  await page.evaluate(() => {
    window.fixture.delayAsr = false;
    window.fixture.asrText = "当前素材的转写";
  });
  await page.getByRole("button", { name: "更换音频" }).click();
  await expect(page.getByLabel("准确转写")).toHaveValue("当前素材的转写");
  await page.evaluate(() => window.fixture.completeAsr());
  await expect(page.getByText("识别结果与当前文字不同")).toHaveCount(0);
  await expect(page.getByLabel("准确转写")).toHaveValue("当前素材的转写");
});

test("first-run clone can save without a preview and continue to import", async ({
  page,
}) => {
  await page.goto(
    "/?fixture=desktop&empty=1&referenceRecovery&designCandidate&asrMissing",
  );
  await page
    .getByRole("navigation", { name: "引导步骤" })
    .getByRole("button", { name: /开始使用/ })
    .click();
  await page.getByRole("button", { name: "创建自己的声音" }).click();
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
  await page.getByLabel("音色名称").fill("测试旁白");
  await page.getByLabel("声音描述").fill("温和的旁白声音");
  await page.getByLabel("准确转写").fill("这是一段测试音频。");
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await page.getByRole("button", { name: "继续试听与保存" }).click();
  const save = page.getByRole("button", { name: "保存到音色库" });
  await expect(save).toBeVisible();
  const next = page.getByRole("button", { name: "导入第一本书" });
  await expect(next).toHaveCount(0);
  await save.click();
  await next.click();
  await expect(page).toHaveURL(/\/import\b/);
  const operations = await page.evaluate(() =>
    window.fixture.calls
      .map((call) => call.command)
      .filter((name) =>
        [
          "app_state_complete_onboarding",
          "create_voice_reference_candidate",
          "start_voice_job",
          "save_voice_candidate",
        ].includes(name),
      ),
  );
  expect(operations).toEqual([
    "app_state_complete_onboarding",
    "create_voice_reference_candidate",
    "save_voice_candidate",
  ]);
  await page.goto("/?fixture=desktop&empty=1");
  await expect(
    page.getByRole("heading", { name: "书架", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "跳过全部" })).toHaveCount(0);
  await expect(page.getByText("初始设置", { exact: true })).toHaveCount(0);
});

test("selection preserves the opposite edge and uses the same frames for loop and apply", async ({
  page,
}) => {
  await page.goto(
    "/voices/new?fixture=desktop&entry=setup&auditionMedia&asrMissing",
  );
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await page.getByText("精细剪辑与音量").click();
  const start = page.getByRole("slider", { name: "起点" });
  const end = page.getByRole("slider", { name: "终点" });
  await page.getByRole("button", { name: "推荐片段" }).click();
  const seconds = page.getByRole("spinbutton", { name: /起点/ });
  await seconds.fill("99");
  await seconds.press("Enter");
  await expect(start).toHaveValue("62399");
  await expect(end).toHaveValue("62400");
  await page.getByRole("button", { name: "推荐片段" }).click();
  const finish = page.getByRole("spinbutton", { name: /终点/ });
  await finish.fill("-2");
  await finish.press("Enter");
  await expect(start).toHaveValue("3200");
  await expect(end).toHaveValue("3201");
  await page.getByRole("button", { name: "推荐片段" }).click();
  await start.press("ArrowRight");
  await end.press("ArrowLeft");
  await page.getByRole("button", { name: "放大选区" }).click();
  await expect(page.getByRole("button", { name: "查看全段" })).toBeVisible();
  await expect(page.getByText("选中 3.70 秒")).toBeVisible();
  await expect(page.locator('svg[data-resolution="selection"]')).toBeVisible();
  expect(
    await page.evaluate(
      () =>
        window.fixture.calls
          .filter((call) => call.command === "voice_selection_peaks")
          .at(-1).args,
    ),
  ).toMatchObject({ start: 3201, end: 62399 });

  // Exercise the browser media element with a local PCM fixture.
  const frames = 62399 - 3201;
  const wav = Buffer.alloc(44 + frames * 2);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(frames * 2, 40);
  await page.evaluate(
    (url) => {
      window.__TAURI_INTERNALS__.convertFileSrc = () => url;
      const NativeAudio = window.Audio;
      window.Audio = function (...args) {
        window.selectionAudio = new NativeAudio(...args);
        return window.selectionAudio;
      };
    },
    "data:audio/wav;base64," + wav.toString("base64"),
  );
  await page.getByRole("checkbox", { name: "循环试听" }).check();
  await page.getByRole("button", { name: "试听选区" }).click();
  await page.waitForFunction(
    () => window.selectionAudio?.loop && window.selectionAudio.currentTime > 0,
  );
  expect(await page.evaluate(() => window.selectionAudio.duration)).toBeCloseTo(
    frames / 16000,
    3,
  );
  await start.press("ArrowRight");
  await page.waitForFunction(() => window.selectionAudio.paused);
  await start.press("ArrowLeft");
  await page.getByRole("button", { name: "应用到参考录音" }).click();
  await expect(page.getByText("Clip-2.wav", { exact: true })).toBeVisible();
  const edits = await page.evaluate(() =>
    window.fixture.calls
      .filter((call) => call.command === "edit_voice_clip")
      .map((call) => call.args.edit),
  );
  expect(edits).toHaveLength(2);
  expect(edits[0]).toMatchObject({ start: 3201, end: 62399 });
  expect(edits[1]).toEqual(edits[0]);
  await page.getByText("精细剪辑与音量").click();
  await page.getByRole("checkbox", { name: "音量标准化" }).check();
  await page.getByRole("button", { name: "应用到参考录音" }).click();
  await expect(page.getByText("Clip-3.wav", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "撤销上次处理" }).click();
  await expect(page.getByText("Clip-2.wav", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "恢复原始录音" }).click();
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
});

for (const [kind, report, message] of [
  [
    "silent",
    { active_frames: 0, quiet: true, noisy: null },
    "未检测到有效声音",
  ],
  ["weak", { quiet: true, noisy: null }, "音量偏低，可试听音量标准化效果。"],
  ["clipped", { clipped: true }, "可能失真，请降低输入音量。"],
  ["unknown", { noisy: null }, "背景声无法判断，请回听确认。"],
]) {
  test(
    "clip quality separates hard limits and advice: " + kind,
    async ({ page }) => {
      await page.goto(
        "/voices/new?fixture=desktop&entry=setup&asrMissing&referenceRecovery",
      );
      await page.getByRole("button", { name: "选择参考音频" }).waitFor();
      await page.evaluate((value) => {
        window.fixture.clipReport = value;
      }, report);
      await page.getByRole("button", { name: "选择参考音频" }).click();
      await expect(page.getByText(message, { exact: false })).toBeVisible();
      await page.getByLabel("音色名称").fill("旁白");
      await page.getByLabel("声音描述").fill("清晰");
      await page.getByLabel("准确转写").fill("用于检查的旁白。");
      await page.getByRole("checkbox", { name: /我有权使用/ }).check();
      const action = page.getByRole("button", { name: "继续试听与保存" });
      if (kind === "silent") {
        await expect(action).toBeDisabled();
        await expect(
          page.getByRole("button", { name: "试听选区" }),
        ).toHaveCount(0);
      } else {
        await expect(action).toBeEnabled();
        await action.click();
        await expect(page.getByRole("article", { name: "旁白" })).toBeVisible();
      }
    },
  );
}

for (const manual of [false, true]) {
  test(
    "recommended clip counts only the applied range " +
      (manual ? "manual" : "accepted"),
    async ({ page }, info) => {
      await page.route("**/src/lib/telemetry.ts*", async (route) => {
        if (route.request().url().includes("original")) return route.continue();
        await route.fulfill({
          contentType: "text/javascript",
          body: `export * from "/src/lib/telemetry.ts?original";
          export function currentCloneEpoch() { return 1; }
          export function captureAnalyticsEvent(name, props) {
            (window.studioEvents ??= []).push({name, props});
          }`,
        });
      });
      await page.setViewportSize({ width: 730, height: 620 });
      await page.goto(
        "/voices/new?fixture=desktop&entry=setup&asrMissing&referenceRecovery",
      );
      const choose = page.getByRole("button", { name: "选择参考音频" });
      await choose.waitFor();
      await page.evaluate(() => {
        window.fixture.clipReport = {
          frames: 640000,
          active_frames: 430000,
          trim: [16000, 590000],
          suggestions: [
            [32000, 160000],
            [352000, 480000],
          ],
        };
      });
      await choose.click();
      const group = page.getByRole("group", { name: "推荐片段" });
      const second = group.getByRole("button").nth(1);
      await second.press("Enter");
      await expect(second).toHaveAttribute("aria-pressed", "true");
      await page.getByText("精细剪辑与音量").click();
      const start = page.getByRole("slider", { name: "起点" });
      await expect(start).toHaveValue("352000");
      await expect(page.getByRole("slider", { name: "终点" })).toHaveValue(
        "480000",
      );
      if (manual) {
        await start.press("ArrowRight");
        await expect(second).toHaveAttribute("aria-pressed", "false");
      }
      await page.screenshot({ path: info.outputPath("ranges.png") });
      await page.getByRole("button", { name: "应用到参考录音" }).click();
      await expect(page.getByText("Clip.wav", { exact: true })).toBeVisible();
      await page.getByLabel("音色名称").fill("旁白");
      await page.getByLabel("声音描述").fill("清晰");
      await page.getByLabel("准确转写").fill("录音的私有文本");
      await page.getByRole("checkbox", { name: /我有权使用/ }).check();
      await page.getByRole("button", { name: "继续试听与保存" }).click();
      await expect(page.getByRole("article", { name: "旁白" })).toBeVisible();
      const { edit, events } = await page.evaluate(() => ({
        edit: window.fixture.calls.find((c) => c.command === "edit_voice_clip")
          .args.edit,
        events: window.studioEvents.filter((e) =>
          [
            "voice_reference_trimmed",
            "voice_reference_processing_result",
            "voice_reference_ready",
          ].includes(e.name),
        ),
      }));
      expect(edit).toMatchObject({
        start: manual ? 352001 : 352000,
        end: 480000,
      });
      expect(events).toMatchObject([
        {
          name: "voice_reference_trimmed",
          props: { method: manual ? "manual" : "recommended" },
        },
        {
          name: "voice_reference_processing_result",
          props: { operation: "trim", action: "apply", outcome: "success" },
        },
        {
          name: "voice_reference_ready",
          props: {
            recommended_offered: true,
            recommended_accepted: !manual,
            processed: true,
            edited: true,
          },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain("私有文本");
    },
  );
}

test("missing recommendations preserve manual editing", async ({ page }) => {
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  const choose = page.getByRole("button", { name: "选择参考音频" });
  await choose.waitFor();
  await page.evaluate(() => {
    window.fixture.clipReport = { suggestions: [] };
  });
  await choose.click();
  await expect(page.getByTestId("clip-suggestion-hint")).toContainText(
    "可保留全段或手动选择",
  );
  await expect(page.getByRole("button", { name: "推荐片段" })).toHaveCount(0);
  await page.getByText("精细剪辑与音量").click();
  const start = page.getByRole("slider", { name: "起点" });
  await start.press("ArrowRight");
  await expect(start).toHaveValue("1");
});

async function watchRecorder(page) {
  await page.route("**/src/lib/telemetry.ts*", async (route) => {
    if (route.request().url().includes("original")) return route.continue();
    await route.fulfill({
      contentType: "text/javascript",
      body: `export * from "/src/lib/telemetry.ts?original";
        export function currentCloneEpoch() { return 1; }
        export function captureAnalyticsEvent(name, props) {
          if (name.startsWith("voice_recording_")) (window.recordingEvents ??= []).push({name,props});
          if (name === "voice_clone_attempt_ended")
            (window.micSummaries ??= []).push(props);
        }`,
    });
  });
}

test("retaining a second mic clip is one rerecord and zero audition retries", async ({
  page,
}) => {
  await watchRecorder(page);
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.getByRole("button", { name: "麦克风录音" }).click();
  for (const [index, name] of ["开始录音", "重新录制"].entries()) {
    await page.getByLabel("朗读内容").fill("私有文稿" + index);
    await page.getByRole("button", { name }).click();
    await page
      .getByRole("button", { name: "结束录音" })
      .click({ timeout: 15000 });
    await expect(page.getByLabel("准确转写")).toHaveValue("私有文稿" + index);
  }
  await page.getByRole("button", { name: "移除参考音频" }).click();
  const summaries = await page.evaluate(() => window.micSummaries);
  expect(summaries).toMatchObject([
    { source_kind: "mic", rerecord_bucket: "0", retry_bucket: "0" },
    { source_kind: "mic", rerecord_bucket: "1", retry_bucket: "0" },
  ]);
  expect(JSON.stringify(summaries)).not.toContain("私有文稿");
});

test("recording stops at the limit, blocks playback and releases the device on page close", async ({
  page,
}) => {
  await watchRecorder(page);
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("选择参考音频").click();
  await button("推荐片段").click();
  await expect(button("试听选区")).toBeEnabled();
  await button("麦克风录音").click();
  await page.getByLabel("输入设备").selectOption({ label: "Fixture input" });
  await button("开始录音").click();
  await expect(button("试听选区")).toBeDisabled();
  await expect(button("更换音频")).toBeDisabled();
  await expect(button("关闭录音")).toHaveCount(0);
  await button("放弃录音").click();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "start_voice_recording"),
    ),
  ).toBe(false);
  await page.evaluate(() => {
    window.fixture.micStatus = { seconds: 54.5, peak: 0.7 };
  });
  await button("开始录音").click();
  await expect(page.getByText(/即将达到 60 秒/)).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByRole("meter", { name: "输入音量" })).toHaveAttribute(
    "value",
    "0.7",
  );
  await page.screenshot({ path: test.info().outputPath("meter.png") });
  await expect(button("试听选区")).toBeDisabled();
  await page.evaluate(() => {
    window.fixture.micStatus = { seconds: 60, finished: true };
  });
  await expect(page.getByText(/录音已达到 60 秒上限/)).toBeVisible();
  await expect(page.getByText("Microphone.wav", { exact: true })).toBeVisible();
  await expect(button("试听选区")).toHaveCount(0);
  await expect(button("推荐片段")).toBeEnabled();
  await page.evaluate(() => {
    window.fixture.micStatus = { seconds: 1 };
  });
  await button("重新录制").click();
  await expect(button("结束录音")).toBeEnabled({ timeout: 15000 });
  await page.evaluate(() =>
    window.dispatchEvent(new PageTransitionEvent("pagehide")),
  );
  await expect(button("关闭录音")).toBeEnabled();
  await button("关闭录音").click();
  await expect(page.getByText("Microphone.wav", { exact: true })).toBeVisible();
  const { calls, events } = await page.evaluate(() => ({
    calls: window.fixture.calls
      .filter((c) =>
        ["start_voice_recording", "end_voice_recording"].includes(c.command),
      )
      .map((c) => c.args),
    events: window.recordingEvents,
  }));
  expect(calls).toMatchObject([
    { device: "Fixture input" },
    { keep: true },
    { device: "Fixture input" },
    { keep: false },
  ]);
  expect(events).toMatchObject([
    { name: "voice_recording_permission_result", props: { status: "granted" } },
    { name: "voice_recording_started", props: { script: "natural" } },
    {
      name: "voice_recording_completed",
      props: { outcome: "success", duration_bucket: "gte60" },
    },
    { name: "voice_recording_permission_result" },
    { name: "voice_recording_restarted" },
    { name: "voice_recording_started" },
    { name: "voice_recording_completed", props: { outcome: "cancelled" } },
  ]);
  expect(JSON.stringify(events)).not.toContain("Fixture input");
});

test("an input that never returns samples expires without a start or a clip", async ({
  page,
}) => {
  await watchRecorder(page);
  await page.goto("/voices/new?fixture=desktop&entry=setup&asrMissing");
  await page.getByRole("button", { name: "麦克风录音" }).click();
  await page.evaluate(() => {
    window.fixture.micStatus = { seconds: 0, peak: 0 };
  });
  await page.getByRole("button", { name: "开始录音" }).click();
  await expect(page.getByRole("button", { name: "结束录音" })).toBeDisabled({
    timeout: 15000,
  });
  await expect(page.getByText(/未收到声音/)).toBeVisible({ timeout: 15000 });
  expect(await page.evaluate(() => window.recordingEvents)).toMatchObject([
    { name: "voice_recording_permission_result" },
    {
      name: "voice_recording_completed",
      props: { outcome: "failed", reason: "device" },
    },
  ]);
  await expect(
    page.getByRole("button", { name: "选择参考音频" }),
  ).toBeEnabled();
  await expect(page.getByText("Microphone.wav", { exact: true })).toHaveCount(
    0,
  );
});

test("first clone can use local defaults, pending cuts cannot submit and the newest voice comes first", async ({page}) => {
  await page.setViewportSize({width: 760, height: 680});
  await page.goto("/voices/new?fixture=desktop&entry=setup&referenceRecovery&designCandidate&voiceAudition&auditionForm&asrReady");
  const button = name => page.getByRole("button", { name, exact: true });
  const rights = page.getByRole("checkbox", {name: /我有权使用/});
  const next = button("继续试听与保存");
  await button("选择参考音频").click();
  await expect(page.getByLabel("音色名称")).toHaveValue("我的声音");
  await expect(page.getByLabel("准确转写")).toHaveValue("自动识别的参考文本");
  await expect(page.getByLabel("声音描述")).not.toHaveValue("");
  await rights.check();
  await expect(next).toBeEnabled();
  await button("推荐片段").click();
  await expect(next).toBeDisabled();
  await expect(page.getByText("请先应用或重置选区，再继续。")).toBeVisible();
  await button("重置选区").click();
  await next.click();
  await expect(page.getByRole("article", {name: "我的声音"})).toBeVisible();
  await expect(page.getByLabel("音色名称")).toHaveValue("");
  await expect(page.getByLabel("准确转写")).toHaveCount(0);
  await page.getByLabel("音色名称").fill("第二位旁白");
  await button("选择参考音频").click();
  await expect(page.getByLabel("音色名称")).toHaveValue("第二位旁白");
  await rights.check();
  await next.click();
  await expect(page.getByRole("article").first()).toHaveAccessibleName("第二位旁白");
  await expect(page.getByLabel("音色名称")).toHaveValue("第二位旁白");
});
