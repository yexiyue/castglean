import { expect, test } from "@playwright/test";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const transcript = (page) =>
  page.getByRole("textbox", { name: "逐字稿", exact: true });
const checked = (page) =>
  page.getByRole("checkbox", { name: "我已核对逐字稿与录音一致" });
const rights = (page) =>
  page.getByRole("checkbox", { name: "我有权使用这段录音克隆声音" });
const save = (page) => button(page, "保存到音色库");
const importAudio = (page) => button(page, "导入音频").click();
const takes = (page) => page.getByRole("list", { name: "本次录音" });
const included = (page, index) =>
  takes(page).getByRole("checkbox", { name: `第 ${index} 段`, exact: true });
const activate = (page, index) =>
  takes(page)
    .getByRole("button", { name: new RegExp(`^第 ${index} 段`) })
    .click();
const argsFor = (page, command) =>
  page.evaluate(
    (name) =>
      window.fixture.calls.filter((c) => c.command === name).map((c) => c.args),
    command,
  );

async function expectClonePage(page, entry) {
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/voices/clone" &&
      url.searchParams.get("entry") === entry,
  );
  await expect(
    page.getByRole("heading", { name: "音色克隆", level: 1, exact: true }),
  ).toBeVisible();
}

async function review(page, text) {
  if (text) await transcript(page).fill(text);
  await checked(page).check();
  await rights(page).check();
}

async function requestPartialSave(page) {
  await save(page).click();
  const dialog = page.getByRole("alertdialog");
  await expect(button(dialog, "仅保存已选片段")).toBeVisible();
  expect(await argsFor(page, "create_voice_reference_candidate")).toHaveLength(
    0,
  );
  expect(await argsFor(page, "save_voice_candidate")).toHaveLength(0);
  return dialog;
}

async function expectSaved(page, name) {
  await expect(page).toHaveURL(/\/voices\/?(?:[?#]|$)/);
  await expect(
    page.getByRole("tab", { name: "音色库", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const inspector = page.getByRole("region", { name, exact: true });
  await expect(
    inspector.getByText("已保存到音色库", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("已保存到音色库", { exact: true })).toHaveCount(
    1,
  );
  // The list stays mounted behind the inspector on narrow windows.
  await expect(
    page.getByRole("button", {
      name: `查看音色「${name}」`,
      exact: true,
      includeHidden: true,
    }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    inspector.getByRole("button", { name: /^导入(新书|第一本书)$/ }),
  ).toBeVisible();
  await expect(button(page, "完成")).toHaveCount(0);
  await expect(button(page, "查看音色库")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "查看音色库" })).toHaveCount(0);
  return inspector;
}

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
  await expectClonePage(page, "setup");
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) =>
        ["open_listen", "pick_voice_reference_audio"].includes(c.command),
      ),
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

test("applying and undoing a cut require review again and preserve the last manual text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 730, height: 640 });
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&theme=dark&asrMissing",
  );
  await importAudio(page);
  await review(page, "第一条的手工文字");
  await expect(save(page)).toBeEnabled();
  await page.getByText("精细剪辑与音量").click();
  await button(page, "去首尾静音").click();
  await button(page, "应用到参考录音").click();
  await expect(transcript(page)).toHaveValue("");
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  expect(await argsFor(page, "edit_voice_clip")).toMatchObject([
    { audio: "staged-audio-1", edit: { start: 1600, end: 65600 } },
  ]);
  await button(page, "找回上次文字").click();
  await expect(transcript(page)).toHaveValue("第一条的手工文字");
  await expect(checked(page)).not.toBeChecked();
  await review(page, "修订过的手工文字");
  await button(page, "撤销").click();
  await expect(transcript(page)).toHaveValue("");
  await expect(rights(page)).not.toBeChecked();
  await button(page, "找回上次文字").click();
  await expect(transcript(page)).toHaveValue("修订过的手工文字");
  await expect(checked(page)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  expect((await argsFor(page, "inspect_voice_clip")).at(-1).audio).toBe(
    "staged-audio-1",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(await argsFor(page, "transcribe_voice_reference_audio")).toHaveLength(
    0,
  );
});

test("partial imports keep successful edits, allow another pick and require explicit inclusion", async ({
  page,
}) => {
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&asrMissing&referenceRecovery&designCandidate",
  );
  await page.evaluate(() => {
    window.fixture.mixedClips = true;
  });
  await importAudio(page);
  const failed = page
    .getByRole("alert")
    .filter({ hasText: "未能导入以下文件" });
  await expect(failed).toContainText("bad.wav");
  await expect(failed).toContainText("large.wav");
  await expect(takes(page).getByRole("button")).toHaveCount(2);
  await expect(included(page, 1)).toBeDisabled();
  await review(page, "上一段");
  await expect(included(page, 1)).toBeEnabled();
  await expect(included(page, 1)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  await activate(page, 2);
  await expect(transcript(page)).toHaveValue("");
  await review(page, "第二段");
  await activate(page, 1);
  await expect(transcript(page)).toHaveValue("上一段");
  await expect(checked(page)).toBeChecked();
  await expect(rights(page)).toBeChecked();
  await expect(
    takes(page).getByRole("checkbox", { checked: true }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    window.fixture.mixedClips = false;
  });
  await importAudio(page);
  await expect(takes(page).getByRole("button")).toHaveCount(3);
  await expect(failed).toHaveCount(0);
  await expect(transcript(page)).toHaveValue("");
  await review(page, "补选的录音");
  await included(page, 3).check();
  await activate(page, 1);
  await expect(transcript(page)).toHaveValue("上一段");
  await expect(included(page, 1)).not.toBeChecked();
  await expect(included(page, 3)).toBeChecked();
  await activate(page, 3);
  await transcript(page).fill("补选后更正");
  await expect(included(page, 3)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  await review(page);
  await expect(included(page, 3)).not.toBeChecked();
  await included(page, 3).check();
  await activate(page, 1);
  expect(await argsFor(page, "discard_voice_reference_audio")).toHaveLength(0);
  const dialog = await requestPartialSave(page);
  await button(dialog, "取消").click();
  await expect(dialog).toBeHidden();
  await expect(transcript(page)).toHaveValue("上一段");
  await expect(included(page, 1)).not.toBeChecked();
  await expect(included(page, 2)).not.toBeChecked();
  await expect(included(page, 3)).toBeChecked();
  expect(await argsFor(page, "discard_voice_reference_audio")).toHaveLength(0);
  const retry = await requestPartialSave(page);
  await button(retry, "仅保存已选片段").click();
  await expectSaved(page, "我的声音");
  expect(await argsFor(page, "create_voice_reference_candidate")).toMatchObject(
    [{ audio: "staged-audio-2", transcript: "补选后更正" }],
  );
  expect(await argsFor(page, "save_voice_candidate")).toHaveLength(1);
  expect(await argsFor(page, "edit_reference_set")).toHaveLength(0);
});

test("file, listening handoff and another file share a draft and save only chosen takes", async ({
  page,
}) => {
  await page.goto(
    "/voices?fixture=desktop&asrMissing&referenceRecovery&designCandidate",
  );
  const clone = page.getByRole("link", { name: "音色克隆", exact: true });
  await expect(clone).toBeVisible();
  // Simulate a closed capture window with one synthetic take. Never start a device.
  await page.evaluate(() => {
    const bridge = window.__TAURI_INTERNALS__;
    const invoke = bridge.invoke.bind(bridge);
    const original = {
      audio: "staged-audio-system",
      file_name: "",
      duration: 4.2,
    };
    let snapshot = null;
    bridge.invoke = async (command, args) => {
      if (command === "listen_sources") return [["output", "Synthetic"]];
      if (command === "listen_snapshot") return structuredClone(snapshot);
      if (command === "open_listen") {
        window.openArgs = args;
        snapshot = {
          ticket: "synthetic",
          owner: "pending",
          sequence: 1,
          capacity: 7,
          source: null,
          capture: null,
          error: null,
          clips: [
            {
              id: "system",
              source_kind: "system",
              revision: 1,
              original,
              selected: original,
              isolated: null,
              selected_isolated: false,
              interrupted: false,
              limited: false,
              stage: "ready",
              error: null,
              transcript: "小窗的文字",
            },
          ],
        };
        return structuredClone(snapshot);
      }
      if (command === "listen_control") {
        if (args.ticket !== snapshot.ticket) throw "invalid";
        if (args.action.kind === "accept") {
          snapshot.owner = "main";
          snapshot.sequence++;
          return structuredClone(snapshot);
        }
        if (args.action.kind === "release") {
          snapshot = null;
          return null;
        }
        throw "invalid";
      }
      return invoke(command, args);
    };
  });
  await clone.click();
  await expectClonePage(page, "library");
  await importAudio(page);
  await page.getByLabel("音色名称").fill("混合参考");
  await page.getByLabel("声音描述").fill("清晰、沉稳");
  await transcript(page).fill("文件一");
  await button(page, "听声克隆").click();
  await expect(transcript(page)).toHaveValue("小窗的文字");
  expect(await page.evaluate(() => window.openArgs)).toMatchObject({
    capacity: 7,
  });
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await review(page);
  await included(page, 2).check();
  await page.evaluate(() =>
    window.fixture.fireDragEvent("enter", ["/tmp/synthetic.wav"]),
  );
  await expect(page.getByText("松开以导入音频")).toBeVisible();
  await page.evaluate(() =>
    window.fixture.fireDragEvent("drop", ["/tmp/synthetic.wav"]),
  );
  await expect(takes(page).getByRole("button")).toHaveCount(3);
  expect(await argsFor(page, "pick_voice_reference_audio")).toMatchObject([
    { dropped: false },
    { dropped: true },
  ]);
  await expect(included(page, 2)).toBeChecked();
  await expect(page.getByLabel("音色名称")).toHaveValue("混合参考");
  await expect(page.getByLabel("声音描述")).toHaveValue("清晰、沉稳");
  await review(page, "文件二");
  await included(page, 3).check();
  await activate(page, 1);
  await expect(transcript(page)).toHaveValue("文件一");
  await expect(included(page, 1)).not.toBeChecked();
  const dialog = await requestPartialSave(page);
  await button(dialog, "仅保存已选片段").click();
  const inspector = await expectSaved(page, "混合参考");
  await expect(button(inspector, "去书中确认")).toBeDisabled();
  await inspector
    .getByLabel("选择应用到的书籍")
    .selectOption({ label: "山海之间" });
  await expect(button(inspector, "去书中确认")).toBeEnabled();
  expect(await argsFor(page, "create_voice_reference_candidate")).toMatchObject(
    [
      {
        audio: "staged-audio-system",
        transcript: "小窗的文字",
        name: "混合参考",
      },
      { audio: "staged-audio-2", transcript: "文件二", name: "混合参考" },
    ],
  );
  expect(await argsFor(page, "save_voice_candidate")).toHaveLength(1);
  expect(await argsFor(page, "edit_reference_set")).toMatchObject([
    { edit: { type: "add" } },
  ]);
  await expect(page.getByRole("combobox", { name: /参考版本/ })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /保存映射|替换映射/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(inspector).toHaveCount(0);
  await button(page, "查看音色「混合参考」").click();
  await expect(inspector).toBeVisible();
  await expect(page.getByText("已保存到音色库", { exact: true })).toHaveCount(
    0,
  );
});

test("removing an appended take releases only its audio and returns to the reviewed single take", async ({
  page,
}) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing");
  await importAudio(page);
  await review(page, "要保留的第一段");
  await expect(save(page)).toBeEnabled();
  await importAudio(page);
  await expect(transcript(page)).toHaveValue("");
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await expect(included(page, 2)).toBeDisabled();
  await button(page, "推荐片段").click();
  await button(page, "应用到参考录音").click();
  await expect(button(page, "撤销")).toBeVisible();
  await button(page, "移除").click();
  await button(page, "取消").click();
  expect(await argsFor(page, "discard_voice_reference_audio")).toHaveLength(0);
  await button(page, "移除").click();
  await button(page, "确认移除").click();
  await expect(takes(page)).toHaveCount(0);
  await expect(transcript(page)).toHaveValue("要保留的第一段");
  await expect(checked(page)).toBeChecked();
  await expect(rights(page)).toBeChecked();
  await expect(save(page)).toBeEnabled();
  const released = (await argsFor(page, "discard_voice_reference_audio")).map(
    ({ audio }) => audio,
  );
  expect(released.sort()).toEqual(["clip-sample-1", "staged-audio-2"]);
});

test("automatic descriptions are local and online consent is scoped to the current audio", async ({
  page,
}) => {
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&asrMissing&voiceLlm&llmFixture",
  );
  const calls = async () =>
    (await argsFor(page, "describe_voice_reference_audio")).map(
      ({ audio, onlineTarget, transcript }) => [audio, onlineTarget !== null, transcript],
    );
  await importAudio(page);
  await expect.poll(calls).toEqual([["staged-audio-1", false, null]]);
  await transcript(page).fill("甲".repeat(119) + "🌳不会发送");
  await page.getByText("声音特征与描述选项").click();
  const consent = page.getByRole("checkbox", { name: /允许点击/ });
  await consent.check();
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await button(page, "AI 生成描述").click();
  await expect.poll(calls).toEqual([
    ["staged-audio-1", false, null],
    ["staged-audio-1", true, "甲".repeat(119) + "🌳"],
  ]);
  await importAudio(page);
  await expect(transcript(page)).toHaveValue("");
  await page.getByText("声音特征与描述选项").click();
  await expect(consent).not.toBeChecked();
  await button(page, "自动生成描述").click();
  await expect
    .poll(async () => (await calls()).at(-1))
    .toEqual(["staged-audio-2", false, null]);
  expect((await calls()).filter(([, online]) => online)).toHaveLength(1);
});

test("SenseVoice alone transcribes imports and a second ready model leaves corrections intact", async ({ page }) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&senseVoiceReady");
  await importAudio(page);
  await expect(transcript(page)).toHaveValue("自动识别的参考文本");
  await expect(button(page, "启用本地自动识别")).toHaveCount(0);
  await transcript(page).fill("保留我的修改");
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "asr", model: "qwen3-asr-0.6b", task_id: 1, sequence: 1, state: "Ready" },
  }));
  await expect(transcript(page)).toHaveValue("保留我的修改");
  await importAudio(page);
  await expect(transcript(page)).toHaveValue("自动识别的参考文本");
  await activate(page, 1);
  await expect(transcript(page)).toHaveValue("保留我的修改");
  expect(await argsFor(page, "transcribe_voice_reference_audio")).toEqual([
    { audio: "staged-audio-1" }, { audio: "staged-audio-2" },
  ]);
  expect(await argsFor(page, "prepare_model")).toEqual([]);
});

test("missing transcription offers only SenseVoice and preserves manual text after preparation", async ({ page }) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing");
  await importAudio(page);
  await transcript(page).fill("手写逐字稿");
  await button(page, "启用本地自动识别").click();
  const prompt = page.locator('[data-slot="inline-model-prompt"]').filter({ hasText: "SenseVoiceSmall" });
  await expect(prompt).not.toContainText("Qwen3-ASR");
  await prompt.getByRole("button", { name: /下载/ }).click();
  const plan = page.getByRole("dialog", { name: "准备模型资源" });
  await expect(plan).toContainText("240 MB");
  expect(await argsFor(page, "prepare_model")).toEqual([]);
  await plan.getByRole("button", { name: "开始准备" }).click();
  await expect(button(page, "重新识别")).toBeEnabled();
  await expect(transcript(page)).toHaveValue("手写逐字稿");
  expect(await argsFor(page, "transcribe_voice_reference_audio")).toEqual([]);
  expect(await argsFor(page, "prepare_model")).toMatchObject([
    { backend: "asr", model: "sensevoice-small-int8" },
  ]);
});

test("a late transcript cannot overwrite a manual correction, retry keeps a recoverable copy", async ({
  page,
}) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrReady");
  await page.evaluate(() => {
    window.fixture.delayAsr = true;
  });
  await importAudio(page);
  await page.waitForFunction(() => !!window.fixture.completeAsr);
  await transcript(page).fill("人工核对过的文字");
  await page.evaluate(() => {
    window.fixture.delayAsr = false;
    window.fixture.completeAsr();
  });
  const retry = button(page, "重新识别");
  await expect(retry).toBeEnabled();
  await expect(transcript(page)).toHaveValue("人工核对过的文字");
  await page.evaluate(() => {
    window.fixture.failAsr = true;
  });
  await retry.click();
  await expect(
    page.getByRole("alert").filter({ hasText: /识别|转写/ }),
  ).toBeVisible();
  await expect(transcript(page)).toHaveValue("人工核对过的文字");
  await page.evaluate(() => {
    window.fixture.failAsr = false;
  });
  await retry.click();
  await expect(transcript(page)).toHaveValue("自动识别的参考文本");
  await button(page, "找回上次文字").click();
  await expect(transcript(page)).toHaveValue("人工核对过的文字");
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
});

test("the wide clone editor divider spans the workspace below the heading", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/voices/clone?fixture=desktop&entry=library&asrMissing");
  await importAudio(page);
  await review(page, "公开的参考录音。");
  const columns = page.locator('[data-slot="voice-creation-columns"] > section');
  await expect(columns).toHaveCount(2);
  const divider = columns.nth(1);
  await expect(divider.getByTestId("clone-audition")).toBeVisible();
  const edges = await divider.evaluate((panel) => {
    const main = panel.closest("main");
    const heading = main.querySelector('[data-slot="page-heading"]');
    const rect = panel.getBoundingClientRect();
    return {
      width: Number.parseFloat(getComputedStyle(panel).borderLeftWidth),
      topGap: Math.abs(rect.top - heading.getBoundingClientRect().bottom),
      bottomGap: Math.abs(main.getBoundingClientRect().bottom - rect.bottom),
    };
  });
  expect(edges.width).toBeGreaterThan(0);
  expect(edges.topGap).toBeLessThanOrEqual(1);
  expect(edges.bottomGap).toBeLessThanOrEqual(1);

  await page.setViewportSize({ width: 760, height: 650 });
  await expect(divider).toHaveCSS("border-left-width", "0px");
  await expect(save(page)).not.toBeInViewport();
  await save(page).scrollIntoViewIfNeeded();
  await expect(save(page)).toBeInViewport({ ratio: 1 });
});

for (const en of [true, false]) {
  test(
    "clone form fits narrow window " + (en ? "en dark" : "zh light"),
    async ({ page }, info) => {
      await page.setViewportSize({ width: 730, height: 620 });
      await page.goto(
        "/voices/clone?fixture=desktop&asrMissing&entry=setup" +
          (en ? "&locale=en&theme=dark" : ""),
      );
      await button(page, en ? "Listen & Clone" : "听声克隆").waitFor({
        timeout: 30000,
      });
      await expect(
        page.getByRole("button", { name: /Record with microphone|麦克风录音/ }),
      ).toHaveCount(0);
      if (en) {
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
      await button(page, en ? "Import audio" : "导入音频").click();
      const editor = page.getByText(
        en ? "Fine editing and volume" : "精细剪辑与音量",
      );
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
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing");
  await importAudio(page);
  await transcript(page).fill("原来手写的内容");
  await page.evaluate(() => {
    window.fixture.holdPicker = true;
  });
  await importAudio(page);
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
  await expect(transcript(page)).toHaveValue("原来手写的内容");
  await expect(included(page, 2)).toHaveCount(0);
  expect(
    await argsFor(page, "discard_voice_reference_audio"),
  ).not.toContainEqual({ audio: "staged-audio-1" });
});

test("switching the source ignores earlier speech recognition", async ({
  page,
}) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrReady");
  await page.evaluate(() => {
    window.fixture.delayAsr = true;
  });
  await importAudio(page);
  await page.waitForFunction(() => !!window.fixture.completeAsr);
  await page.evaluate(() => {
    window.fixture.delayAsr = false;
    window.fixture.asrText = "当前素材的转写";
  });
  await importAudio(page);
  await expect(transcript(page)).toHaveValue("当前素材的转写");
  await page.evaluate(() => window.fixture.completeAsr());
  await expect(
    takes(page).getByRole("button", { name: /^第 2 段/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(transcript(page)).toHaveValue("当前素材的转写");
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
  await expectClonePage(page, "setup");
  await importAudio(page);
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
  await page.getByLabel("音色名称").fill("测试旁白");
  await page.getByLabel("声音描述").fill("温和的旁白声音");
  await review(page, "这是一段测试音频。");
  await expect(save(page)).toBeEnabled();
  const next = button(page, "导入第一本书");
  await expect(next).toHaveCount(0);
  await save(page).click();
  const inspector = await expectSaved(page, "测试旁白");
  await button(inspector, "导入第一本书").click();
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
  ).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole("button", { name: "跳过全部" })).toHaveCount(0);
  await expect(page.getByText("初始设置", { exact: true })).toHaveCount(0);
});

test("selection preserves the opposite edge and uses the same frames for loop and apply", async ({
  page,
}) => {
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&auditionMedia&asrMissing",
  );
  await importAudio(page);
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
  await page.evaluate((url) => {
    window.__TAURI_INTERNALS__.convertFileSrc = () => url;
    const NativeAudio = window.Audio;
    window.Audio = function (...args) {
      window.selectionAudio = new NativeAudio(...args);
      return window.selectionAudio;
    };
  }, "data:audio/wav;base64," + wav.toString("base64"));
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
  const currentAudio = async () =>
    (await argsFor(page, "inspect_voice_clip")).at(-1)?.audio;
  await expect.poll(currentAudio).toBe("clip-sample-2");
  const edits = (await argsFor(page, "edit_voice_clip")).map(
    ({ edit }) => edit,
  );
  expect(edits).toHaveLength(2);
  expect(edits[0]).toMatchObject({ start: 3201, end: 62399 });
  expect(edits[1]).toEqual(edits[0]);
  await page.getByText("精细剪辑与音量").click();
  await page.getByRole("checkbox", { name: "音量标准化" }).check();
  await page.getByRole("button", { name: "应用到参考录音" }).click();
  await expect.poll(currentAudio).toBe("clip-sample-3");
  expect((await argsFor(page, "edit_voice_clip")).at(-1)).toMatchObject({
    audio: "clip-sample-2",
    edit: { normalize: true },
  });
  await button(page, "撤销").click();
  await expect.poll(currentAudio).toBe("clip-sample-2");
  await button(page, "撤销").click();
  await expect.poll(currentAudio).toBe("staged-audio-1");
  await expect(button(page, "撤销")).toHaveCount(0);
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
        "/voices/clone?fixture=desktop&entry=setup&asrMissing&referenceRecovery&designCandidate",
      );
      await page.getByRole("button", { name: "导入音频" }).waitFor();
      await page.evaluate((value) => {
        window.fixture.clipReport = value;
      }, report);
      await importAudio(page);
      await expect(page.getByText(message, { exact: false })).toBeVisible();
      await page.getByLabel("音色名称").fill("旁白");
      await page.getByLabel("声音描述").fill("清晰");
      await transcript(page).fill("用于检查的旁白。");
      if (kind === "silent") {
        await expect(checked(page)).toBeDisabled();
        await expect(save(page)).toBeDisabled();
        await expect(button(page, "试听选区")).toHaveCount(0);
      } else {
        await review(page);
        await expect(save(page)).toBeEnabled();
        await save(page).click();
        await expectSaved(page, "旁白");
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
        "/voices/clone?fixture=desktop&entry=setup&asrMissing&referenceRecovery&designCandidate",
      );
      const choose = page.getByRole("button", { name: "导入音频" });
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
      await expect(button(page, "撤销")).toBeVisible();
      await page.getByLabel("音色名称").fill("旁白");
      await page.getByLabel("声音描述").fill("清晰");
      await review(page, "录音的私有文本");
      await save(page).click();
      await expectSaved(page, "旁白");
      expect(
        await argsFor(page, "create_voice_reference_candidate"),
      ).toMatchObject([
        { audio: "clip-sample-1", transcript: "录音的私有文本" },
      ]);
      const { edit, events } = await page.evaluate(() => ({
        edit: window.fixture.calls.find((c) => c.command === "edit_voice_clip")
          .args.edit,
        events: window.studioEvents,
      }));
      expect(edit).toMatchObject({
        start: manual ? 352001 : 352000,
        end: 480000,
      });
      expect(
        events.filter((e) =>
          [
            "voice_reference_trimmed",
            "voice_reference_processing_result",
          ].includes(e.name),
        ),
      ).toMatchObject([
        {
          name: "voice_reference_trimmed",
          props: { method: manual ? "manual" : "recommended" },
        },
        {
          name: "voice_reference_processing_result",
          props: { operation: "trim", action: "apply", outcome: "success" },
        },
      ]);
      expect(
        events.filter((e) => e.name === "voice_reference_ready"),
      ).toMatchObject([
        {
          props: {
            source_kind: "file",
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
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing");
  const choose = page.getByRole("button", { name: "导入音频" });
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

test("single take uses local defaults, invalidates review after correction and blocks pending cuts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 760, height: 680 });
  await page.goto(
    "/voices/clone?fixture=desktop&entry=setup&referenceRecovery&designCandidate&asrReady&voiceLlm&llmFixture",
  );
  await importAudio(page);
  await expect(page.getByLabel("音色名称")).toHaveValue("我的声音");
  await expect(transcript(page)).toHaveValue("自动识别的参考文本");
  await expect(page.getByLabel("声音描述")).toHaveValue(/青年女声/);
  await expect(takes(page)).toHaveCount(0);
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await checked(page).check();
  await expect(save(page)).toBeDisabled();
  await rights(page).check();
  await expect(save(page)).toBeEnabled();
  await transcript(page).fill("我校正的文字");
  await expect(checked(page)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  await review(page);
  await button(page, "推荐片段").click();
  await expect(save(page)).toBeDisabled();
  await expect(
    page.getByText("请先应用或还原剪辑，再切换或保存。"),
  ).toBeVisible();
  await expect(button(page, "导入音频")).toBeDisabled();
  await expect(button(page, "听声克隆")).toBeDisabled();
  await button(page, "重置选区").click();
  await expect(save(page)).toBeEnabled();
  await save(page).click();
  await expectSaved(page, "我的声音");
  expect(await argsFor(page, "create_voice_reference_candidate")).toMatchObject(
    [
      {
        name: "我的声音",
        transcript: "我校正的文字",
        audio: "staged-audio-1",
        confirmed: true,
      },
    ],
  );
  expect(await argsFor(page, "start_voice_job")).toHaveLength(0);
  expect(await argsFor(page, "describe_voice_reference_audio")).toMatchObject([
    { onlineTarget: null, transcript: null },
  ]);
  await page.getByRole("link", { name: "文字设计", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "文字设计", level: 1, exact: true }),
  ).toBeVisible();
  await expect(page.getByText("还没有候选音色", { exact: true })).toBeVisible();
  await expect(page.getByRole("article", { name: "我的声音" })).toHaveCount(0);
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "音色中心", exact: true })
    .click();
  await page.getByRole("link", { name: "音色克隆", exact: true }).click();
  await expectClonePage(page, "library");
  await expect(transcript(page)).toHaveCount(0);
  await importAudio(page);
  await expect(page.getByLabel("音色名称")).toHaveValue("我的声音 2");
  await expect(transcript(page)).toHaveValue("自动识别的参考文本");
  await expect(checked(page)).not.toBeChecked();
  await expect(rights(page)).not.toBeChecked();
  await expect(save(page)).toBeDisabled();
  await page.getByLabel("音色名称").fill("第二位旁白");
  await review(page);
  await save(page).click();
  await expectSaved(page, "第二位旁白");
  expect(
    (await argsFor(page, "create_voice_reference_candidate")).map(
      ({ name }) => name,
    ),
  ).toEqual(["我的声音", "第二位旁白"]);
});

test("independent trait downloads refresh analysis without replacing user text", async ({ page }) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing&traits&missingTraits");
  await importAudio(page);
  const description = page.getByLabel("声音描述", { exact: true });
  await expect(description).toHaveValue(/青年女声/);
  await description.fill("保留手写的声音描述");
  await page.getByText("声音特征与描述选项").click();
  const gender = page.getByText("Speaker Gender", { exact: true });
  const age = page.getByText("Speaker Age", { exact: true });
  await expect(gender).toBeVisible();
  await expect(age).toBeVisible();
  await page.evaluate(() => window.fixture.readyTrait("Gender"));
  await expect(gender).toHaveCount(0);
  await expect(age).toBeVisible();
  await page.evaluate(() => window.fixture.readyTrait("Age"));
  await expect(age).toHaveCount(0);
  await expect.poll(async () => (await argsFor(page, "analyze_voice_reference_audio")).length).toBe(3);
  await expect(description).toHaveValue("保留手写的声音描述");
  expect(await argsFor(page, "describe_voice_reference_audio")).toHaveLength(1);
  expect(await argsFor(page, "prepare_model")).toEqual([]);
});

test("a paused transcription download stays visible above manual corrections", async ({ page }) => {
  await page.goto("/voices/clone?fixture=desktop&entry=setup&asrMissing");
  await importAudio(page);
  await transcript(page).fill("保留手写逐字稿");
  await page.evaluate(() => window.fixture.modelChannel.onmessage({
    type: "update",
    update: { backend: "asr", model: "qwen3-asr-0.6b", task_id: 1, sequence: 1,
      state: { Paused: { total_bytes: 1000, downloaded_bytes: 500, current_file: "weights" } } },
  }));
  const prompt = page.locator('[data-slot="inline-model-prompt"]').filter({ hasText: "Qwen3-ASR" });
  await expect(prompt.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "50%");
  await expect(prompt.getByRole("button", { name: "继续下载" })).toBeVisible();
  await expect(button(page, "启用本地自动识别")).toHaveCount(0);
  await expect(transcript(page)).toHaveValue("保留手写逐字稿");
  expect(await argsFor(page, "prepare_model")).toEqual([]);
});
