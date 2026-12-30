import { expect, test } from "@playwright/test";

const route =
  "/voices/clone?fixture=desktop&entry=setup&referenceRecovery&designCandidate&asrMissing&voiceAudition&auditionForm&auditionMedia&failComparison";

async function openCloneFromDesign(page) {
  await expect(page).toHaveURL(/\/voices\/design(?:[?#]|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "文字设计", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "音色克隆" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "音色克隆" })).toHaveCount(0);
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "音色中心", exact: true })
    .click();
  await expect(page).toHaveURL(/\/voices\/?(?:[?#]|$)/);
  await expect(page.getByRole("link", { name: "创建音色" })).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "文字设计", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "音色克隆", exact: true }).click();
  await expect(page).toHaveURL(/\/voices\/clone(?:[?#]|$)/);
  await expect(
    page.getByRole("heading", { level: 1, name: "音色克隆", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "文字设计" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "文字设计" })).toHaveCount(0);
}

const transcript = "测试用的准确转写。";
const saveButton = (page) =>
  page.getByRole("button", { name: "保存到音色库", exact: true });
const previewPanel = (page) => page.getByTestId("clone-audition");
const previewModel = (page) =>
  previewPanel(page).getByRole("combobox", { name: "试听模型", exact: true });
const previewButton = (page) =>
  previewPanel(page).getByRole("button", { name: "试听克隆", exact: true });

async function selectPreviewModel(page, name) {
  const model = previewModel(page);
  await model.click();
  await page.getByRole("option", { name }).click();
  await expect(model).toContainText(name);
}

async function ipcCalls(page, ...commands) {
  return page.evaluate(
    (names) =>
      window.fixture.calls.filter((call) => names.includes(call.command)),
    commands,
  );
}

async function played(page) {
  const receipts = await ipcCalls(page, "mark_clone_preview_played");
  return receipts.map(({ args }) => args.job);
}

async function importDraft(page, extra = "", seconds) {
  await page.goto(route + extra);
  if (seconds) {
    // Duration now comes from the staged file, before a candidate exists.
    await page.evaluate((duration) => {
      window.fixture.clipReport = { frames: duration * 16000 };
    }, seconds);
  }
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
  await page.getByLabel("音色名称").fill("测试旁白");
  await page.getByLabel("声音描述", { exact: true }).fill("低沉的声音");
}

async function review(page, text = transcript) {
  await page.getByRole("textbox", { name: "逐字稿", exact: true }).fill(text);
  await page.getByRole("checkbox", { name: /我已核对逐字稿/ }).check();
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
}

async function reviewedDraft(page, extra = "", seconds) {
  await importDraft(page, extra, seconds);
  await review(page);
  await expect(saveButton(page)).toBeEnabled();
}

async function expectSavedClone(page) {
  await expect(page).toHaveURL(/\/voices\/?(?:[?#]|$)/);
  const notice = page.getByText("已保存到音色库", { exact: true });
  await expect(notice).toHaveCount(1);
  await expect(notice).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "音色库", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  const inspector = page.locator('[data-slot="voice-inspector"]');
  await expect(inspector).toBeVisible();
  await expect(inspector).toHaveAccessibleName("测试旁白");
  await expect(
    page.getByRole("button", { name: /^(完成|查看音色库)$/ }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "查看音色库", exact: true }),
  ).toHaveCount(0);
  return inspector;
}

async function save(page) {
  await saveButton(page).click();
  return expectSavedClone(page);
}

async function openBinding(page, extra = "") {
  await reviewedDraft(page, extra);
  const inspector = await save(page);
  await inspector
    .getByLabel("选择应用到的书籍")
    .selectOption({ label: "山海之间" });
  await expect(
    inspector.getByRole("button", { name: "导入新书" }),
  ).toBeVisible();
  await inspector.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function media(page) {
  const wav = Buffer.alloc(64044);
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
  wav.writeUInt32LE(64000, 40);
  await page.evaluate((url) => {
    window.__TAURI_INTERNALS__.convertFileSrc = () => url;
    window.previewAudio = [];
    window.Audio = new Proxy(window.Audio, {
      construct(target, args) {
        const el = Reflect.construct(target, args);
        window.previewAudio.push(el);
        return el;
      },
    });
  }, "data:audio/wav;base64," + wav.toString("base64"));
}

test("a draft audition only registers playback and leaves the source available for saving", async ({
  page,
}) => {
  await page.setViewportSize({ width: 790, height: 690 });
  await importDraft(page, "&theme=dark");
  await media(page);
  const panel = previewPanel(page);
  const generate = previewButton(page);
  await expect(generate).toHaveCount(0);
  await expect(saveButton(page)).toBeDisabled();
  await page
    .getByRole("textbox", { name: "逐字稿", exact: true })
    .fill(transcript);
  await page.getByRole("checkbox", { name: /我已核对逐字稿/ }).check();
  await expect(generate).toHaveCount(0);
  await expect(saveButton(page)).toBeDisabled();
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await expect(previewModel(page)).toContainText("Kokoro");
  const script = "雨停了，列车进站了。";
  await panel.getByLabel("试听新句").fill(script);
  // Simulate a webview requiring another gesture after asynchronous synthesis.
  await page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = () => {
      HTMLMediaElement.prototype.play = play;
      window.blockedAutoplay = true;
      return Promise.reject(
        new DOMException("Gesture required", "NotAllowedError"),
      );
    };
  });
  await generate.click();
  await expect
    .poll(() => page.evaluate(() => window.blockedAutoplay))
    .toBe(true);
  await expect(panel.getByText(/已合成，尚未播放/)).toBeVisible();
  expect(await played(page)).toEqual([]);
  const draftCalls = await ipcCalls(
    page,
    "preview_voice_reference",
    "start_voice_job",
    "create_voice_reference_candidate",
    "discard_voice_reference_audio",
    "save_voice_candidate",
  );
  expect(draftCalls.map((c) => c.command)).toEqual([
    "preview_voice_reference",
    "start_voice_job",
  ]);
  expect(draftCalls[0].args).toEqual({
    audio: "staged-audio-1",
    transcript,
    confirmed: true,
  });
  const request = draftCalls[1].args.request;
  expect(request).toMatchObject({
    kind: "audition",
    voice: { kind: "candidate", id: expect.any(String) },
    backend: "kokoro",
    model: "kokoro",
    text: script,
  });
  await panel.getByRole("button", { name: /合成结果/ }).click();
  await expect(panel.getByText(/已播放合成结果/)).toBeVisible();
  expect(await played(page)).toEqual([1]);
  await page.screenshot({ path: test.info().outputPath("draft-audition.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await save(page);
  await page.screenshot({ path: test.info().outputPath("saved-voice.png") });
  const writes = await ipcCalls(
    page,
    "dismiss_voice_job",
    "discard_voice_candidate",
    "create_voice_reference_candidate",
    "save_voice_candidate",
  );
  expect(writes.map((c) => c.command)).toEqual([
    "dismiss_voice_job",
    "discard_voice_candidate",
    "create_voice_reference_candidate",
    "save_voice_candidate",
    "discard_voice_candidate",
  ]);
  expect(writes[4].args.id).toBe(writes[3].args.id);
  expect(writes[0].args.id).toBe(1);
  expect(writes[1].args.id).toBe(request.voice.id);
  expect(writes[2].args).toMatchObject({
    audio: "staged-audio-1",
    transcript,
    confirmed: true,
    name: "测试旁白",
  });
  expect(writes[3].args.id).not.toBe(request.voice.id);
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

for (const cancel of [false, true]) {
  test(`a ${cancel ? "cancelled" : "failed"} model change preserves the previous draft audition until retry succeeds`, async ({
    page,
  }) => {
    await reviewedDraft(page, cancel ? "&cancelComparison" : "");
    await media(page);
    const panel = previewPanel(page);
    const generate = previewButton(page);
    await panel.getByLabel("试听新句").fill("这是两个模型的同一份文稿。");
    await generate.click();
    await expect(panel.getByText(/Kokoro · 已播放合成结果/)).toBeVisible();
    await selectPreviewModel(page, "Other model");
    await generate.click();
    if (cancel) {
      await expect(panel.getByText("等待合成")).toBeVisible();
      await panel.getByRole("button", { name: "取消试听" }).click();
      await expect(panel.getByText("已取消试听")).toBeVisible();
      expect(
        (await ipcCalls(page, "cancel_voice_job")).map((c) => c.args.id),
      ).toEqual([2]);
    } else {
      await expect(panel.getByRole("alert")).toContainText("合成失败");
    }
    await expect(panel.getByText(/Kokoro · 已播放合成结果/)).toBeVisible();
    await panel.getByRole("button", { name: /合成结果/ }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => window.previewAudio.filter((a) => !a.paused).length,
        ),
      )
      .toBe(1);
    expect(await played(page)).toEqual([1]);
    await generate.click();
    await expect(panel.getByText(/Other model · 已播放合成结果/)).toBeVisible();
    const requests = (await ipcCalls(page, "start_voice_job")).map(
      (c) => c.args.request,
    );
    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual({ ...requests[0], model: "other" });
    expect(requests[2]).toEqual(requests[1]);
    expect(await ipcCalls(page, "preview_voice_reference")).toHaveLength(1);
    expect(
      (await ipcCalls(page, "dismiss_voice_job")).map((c) => c.args.id),
    ).toEqual([2, 1]);
    expect(await played(page)).toEqual([1, 3]);
    expect(
      await ipcCalls(
        page,
        "create_voice_reference_candidate",
        "save_voice_candidate",
      ),
    ).toHaveLength(0);
  });
}

test("changing a reviewed transcript invalidates the audition before direct save", async ({
  page,
}) => {
  await reviewedDraft(page);
  await media(page);
  await previewButton(page).click();
  await expect(previewPanel(page).getByText(/已播放合成结果/)).toBeVisible();
  const correction = "这次核对后的逐字稿。";
  await page
    .getByRole("textbox", { name: "逐字稿", exact: true })
    .fill(correction);
  await expect(previewButton(page)).toHaveCount(0);
  await expect(saveButton(page)).toBeDisabled();
  await page.getByRole("checkbox", { name: /我已核对逐字稿/ }).check();
  await expect(previewButton(page)).toBeVisible();
  await expect(
    previewPanel(page).getByRole("button", { name: /合成结果/ }),
  ).toHaveCount(0);
  await save(page);
  const [candidate] = await ipcCalls(page, "create_voice_reference_candidate");
  expect(candidate.args.transcript).toBe(correction);
  expect(await ipcCalls(page, "preview_voice_reference")).toHaveLength(1);
  expect(await ipcCalls(page, "start_voice_job")).toHaveLength(1);
});

test("library reference details retry only the failed model with the original comparison script", async ({
  page,
}) => {
  await page.goto(
    "/voices?fixture=desktop&library=library&auditionForm&voiceAudition&auditionMedia&failComparison",
  );
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  await page.getByTestId("reference-versions").click();
  const panel = page.getByTestId("reference-audition");
  const prepare = panel.getByTestId("reference-prepare");
  await expect(prepare).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByLabel("同稿对比")).toBeHidden();
  await prepare.click();
  for (const [label, fragment] of [
    ["原文复述", "山风穿过松林"],
    ["小说旁白", "雨停了"],
    ["人物对白", "你来了"],
    ["情绪表达", "还好"],
  ]) {
    await panel.getByRole("button", { name: label }).click();
    await expect(panel.getByLabel("试听文本")).toHaveValue(
      new RegExp(fragment),
    );
  }
  const text = "这是两个模型的同一份文稿。";
  await panel.getByLabel("试听文本").fill(text);
  await panel.getByLabel("同稿对比").selectOption("kokoro/other");
  await panel.getByRole("button", { name: "生成两条试听" }).click();
  const jobs = panel.locator('[data-slot="studio-job"]');
  await expect(jobs).toHaveCount(2);
  await expect(jobs.first()).toHaveAttribute("data-state", "Succeeded");
  await expect(jobs.nth(1)).toHaveAttribute("data-state", "Failed");
  await expect(
    jobs.nth(1).getByRole("button", { name: /播放结果/ }),
  ).toHaveCount(0);
  await prepare.click();
  await expect(panel.getByLabel("同稿对比")).toBeHidden();
  await prepare.click();
  await expect(panel.getByLabel("同稿对比")).toHaveValue("kokoro/other");
  await panel.getByLabel("试听文本").fill("下一轮新文本。");
  await jobs.nth(1).getByRole("button", { name: "重新尝试" }).click();
  await expect(jobs).toHaveCount(3);
  await expect(jobs.last()).toHaveAttribute("data-state", "Succeeded");
  const requests = (await ipcCalls(page, "start_voice_job")).map(
    (c) => c.args.request,
  );
  expect(requests).toHaveLength(3);
  expect(await ipcCalls(page, "prepare_reference_version")).toHaveLength(1);
  expect(requests[1]).toEqual({ ...requests[0], model: "other" });
  expect(requests[2]).toEqual(requests[1]);
  expect(requests[2].text).toBe(text);
});

test("a saved clone requires a separate book confirmation and replays a lost binding receipt", async ({
  page,
}) => {
  const dialog = await openBinding(page);
  await expect(dialog.getByText("测试旁白")).toBeVisible();
  await expect(dialog.getByLabel("应用目标")).toHaveValue("n");
  await dialog.getByLabel("克隆模型").selectOption({ label: "Other model" });
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
  await page.evaluate(() => {
    window.fixture.loseBindingReply = true;
  });
  await dialog.getByRole("button", { name: "确认应用", exact: true }).click();
  await dialog.getByRole("button", { name: "核对并重试" }).click();
  await expect(dialog.getByText(/已应用到所选目标/)).toBeVisible();
  const calls = await page.evaluate(() =>
    window.fixture.calls
      .filter((c) => c.command === "voice_binding_edit")
      .map((c) => c.args),
  );
  expect(calls).toHaveLength(2);
  expect(calls[0]).toEqual(calls[1]);
  expect(calls[0].edit).toMatchObject({
    type: "bind_clone",
    model: "other",
    voice: { kind: "library" },
  });
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(1);
});

test("an incompatible manual model cannot audition a long clip or block direct saving", async ({
  page,
}) => {
  await reviewedDraft(page, "&longClone", 16);
  const panel = previewPanel(page);
  const generate = previewButton(page);
  await selectPreviewModel(page, "realtime-1.7b");
  await expect(panel.getByText(/当前模型需要 1 至 10 秒/)).toBeVisible();
  await expect(generate).toBeDisabled();
  await selectPreviewModel(page, "nano-candle");
  await expect(generate).toBeEnabled();
  await selectPreviewModel(page, "Qwen3 1.7B");
  await expect(panel.getByText(/当前模型需要 1 至 15 秒/)).toBeVisible();
  await expect(generate).toBeDisabled();
  await save(page);
  expect(
    await ipcCalls(page, "preview_voice_reference", "start_voice_job"),
  ).toHaveLength(0);
});

test("choosing a missing model still allows saving and importing the first book without a download", async ({
  page,
}) => {
  // The shared design resource leaves Kokoro missing and Other model ready.
  await reviewedDraft(page, "&sharedDesign&unready&empty&onboardingCompleted");
  await expect(previewModel(page)).toContainText("Other model");
  await expect(previewButton(page)).toBeEnabled();
  await selectPreviewModel(page, "Kokoro");
  await expect(previewModel(page)).toContainText("未下载");
  await expect(
    previewPanel(page).getByRole("button", { name: /^下载/ }),
  ).toBeVisible();
  await expect(previewButton(page)).toBeDisabled();
  await expect(saveButton(page)).toBeEnabled();
  const inspector = await save(page);
  await expect(
    inspector.getByRole("button", { name: "导入第一本书" }),
  ).toBeVisible();
  await expect(
    inspector.getByRole("button", { name: "去书中确认" }),
  ).toHaveCount(0);
  expect(
    await ipcCalls(
      page,
      "prepare_model",
      "preview_voice_reference",
      "start_voice_job",
    ),
  ).toHaveLength(0);
});

test("conflicting bindings leave the saved voice intact and require another confirmation", async ({
  page,
}) => {
  const dialog = await openBinding(page);
  const confirm = dialog.getByRole("button", { name: "确认应用", exact: true });
  await expect(confirm).toBeEnabled();
  await page.evaluate(() => {
    window.fixture.conflictBinding = true;
  });
  await confirm.click();
  await expect(dialog.getByText(/音色已保存在音色库/)).toBeVisible();
  await page.evaluate(() => {
    window.fixture.conflictBinding = false;
  });
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
  await confirm.click();
  await expect(dialog.getByText(/已应用到所选目标/)).toBeVisible();
  const calls = await page.evaluate(() =>
    window.fixture.calls
      .filter((c) => c.command === "voice_binding_edit")
      .map((c) => c.args),
  );
  expect(calls).toHaveLength(2);
  expect(calls[1].commandId).not.toBe(calls[0].commandId);
  expect(calls[1].edit).toMatchObject({
    type: "bind",
    voice: { kind: "library" },
  });
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(1);
});

test("a removed character is never silently replaced by the narrator", async ({
  page,
}) => {
  const dialog = await openBinding(page, "&cloneRole");
  await dialog.getByLabel("应用目标").selectOption("c:role-1");
  await page.evaluate(() => {
    window.fixture.conflictBinding = true;
    window.fixture.removeCloneRole = true;
  });
  await dialog.getByRole("button", { name: "确认应用", exact: true }).click();
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(dialog.getByLabel("应用目标")).toHaveValue("c:role-1");
  await expect(
    dialog.getByRole("button", { name: "确认应用", exact: true }),
  ).toBeDisabled();
  await dialog.getByRole("button", { name: "暂不应用" }).click();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

test("the model center opens cloning with the chosen model instead of the recommendation", async ({
  page,
}) => {
  await page.goto(
    "/models?fixture=desktop&auditionForm&preferSecond&asrMissing",
  );
  await page.getByRole("button", { name: "Kokoro", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Kokoro" })
    .getByRole("link", { name: "音色克隆", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/voices/clone" &&
      url.searchParams.get("model") === "kokoro/kokoro",
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "音色克隆", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  await review(page);
  await expect(previewModel(page)).toContainText("Kokoro");
  await expect(previewButton(page)).toBeEnabled();
  expect(await ipcCalls(page, "prepare_model", "start_voice_job")).toHaveLength(
    0,
  );
});

test("returning from the project clone entry never writes a binding", async ({
  page,
}) => {
  await page.goto(
    "/project/fixture-project?fixture=desktop&section=characters&onboardingCompleted&auditionForm&referenceRecovery",
  );
  await page
    .getByRole("button", { name: "克隆音色", exact: true })
    .click({ timeout: 15000 });
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/voices/clone" &&
      url.searchParams.get("entry") === "project",
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "音色克隆", exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: /返回「旁白」，不更改声音/ }).click();
  await expect(
    page.getByRole("button", { name: "克隆音色", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

test("saving without playback recovers a lost receipt with the same candidate", async ({
  page,
}) => {
  await reviewedDraft(page);
  await page.evaluate(() => {
    window.fixture.loseCandidateSave = true;
  });
  await saveButton(page).click();
  await expect(page.getByText(/未能确认保存结果/)).toBeVisible();
  await page.getByRole("button", { name: "重试未保存的录音" }).click();
  await expectSavedClone(page);
  const saves = await ipcCalls(page, "save_voice_candidate");
  expect(saves).toHaveLength(2);
  expect(saves[0].args.entry).toBe("setup");
  expect(saves[0].args).toEqual(saves[1].args);
  expect(await ipcCalls(page, "create_voice_reference_candidate")).toHaveLength(
    1,
  );
  expect(
    await ipcCalls(page, "preview_voice_reference", "start_voice_job"),
  ).toHaveLength(0);
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

test("a second take replays a lost append receipt and requires playback before mapping in details", async ({
  page,
}) => {
  await reviewedDraft(page);
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  const takes = page.getByRole("list", { name: "本次录音" });
  await expect(
    takes.getByRole("button", { name: /sample-2\.wav/ }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(takes.getByRole("checkbox", { name: "第 1 段" })).toBeChecked();
  const second = takes.getByRole("checkbox", { name: "第 2 段" });
  await expect(second).toBeDisabled();
  await review(page, "我们在雨夜里相遇。");
  await second.check();
  await page.getByLabel("第 2 段版本名称").fill("雨夜对白");
  await page.evaluate(() => {
    window.fixture.loseVersionReply = true;
  });
  await saveButton(page).click();
  await expect(page.getByText(/未能确认保存结果/)).toBeVisible();
  await page.getByRole("button", { name: "重试未保存的录音" }).click();
  const inspector = await expectSavedClone(page);
  expect(await ipcCalls(page, "save_voice_candidate")).toHaveLength(1);
  const edits = await ipcCalls(page, "edit_reference_set");
  expect(edits).toHaveLength(2);
  expect(edits[0].args).toEqual(edits[1].args);
  expect(edits[0].args).toMatchObject({
    expected: 0,
    edit: { type: "add", label: "雨夜对白", parent: null },
  });
  await inspector.getByTestId("reference-versions").click();
  await expect(page.getByTestId("reference-version")).toHaveValue("0");
  await page.getByTestId("reference-version").selectOption("1");
  await expect(
    page.getByTestId("reference-version").locator("option"),
  ).toHaveCount(2);
  await expect(
    page.getByTestId("reference-version").locator("option:checked"),
  ).toHaveText(/雨夜对白/);
  await expect(page.getByText("听感待确认", { exact: true })).toBeVisible();
  await expect(page.getByTestId("reference-map")).toHaveCount(0);
  await media(page);
  await page.getByTestId("reference-prepare").click();
  const area = page.getByTestId("reference-audition");
  await area.getByRole("button", { name: "生成试听", exact: true }).click();
  await expect(page.getByTestId("reference-confirm")).toBeDisabled();
  await area.getByRole("button", { name: /播放结果/ }).click();
  await page.getByTestId("reference-confirm").click();
  await page.getByTestId("reference-cue").selectOption("anger");
  await page.getByTestId("reference-map").click();
  await expect(page.getByTestId("reference-clear-anger")).toBeVisible();
  await expect(page.getByTestId("reference-delete")).toBeDisabled();
});

test("default, rename, explicit single export and guarded delete in a narrow library", async ({
  page,
}) => {
  await page.setViewportSize({ width: 820, height: 710 });
  await page.goto(
    "/voices?fixture=desktop&library=library&personal=1&auditionForm&voiceAudition&multiReference&theme=dark",
  );
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  const btn = (name) => page.getByTestId("reference-" + name);
  await btn("versions").click();
  await expect(btn("delete")).toBeDisabled();
  await btn("version").selectOption("1");
  await btn("rename").click();
  await btn("rename-input").fill("怒气");
  await btn("action-submit").click();
  await expect(page.getByText("已保存版本名称。")).toBeVisible();
  await btn("default").click();
  await btn("action-submit").click();
  await expect(page.getByText(/已设为默认版本/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("versions.png") });
  await expect(btn("delete")).toBeDisabled();
  await btn("export").click();
  await expect(page.getByText(/音色包只包含所选版本/)).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some(
        (c) => c.command === "export_reference_version",
      ),
    ),
  ).toBe(false);
  await btn("action-submit").click();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          window.fixture.calls.find(
            (c) => c.command === "export_reference_version",
          )?.args.version,
      ),
    )
    .toBe("b".repeat(64));
  await btn("version").selectOption("0");
  await btn("default").click();
  await btn("action-submit").click();
  await btn("version").selectOption("1");
  await btn("clear-anger").click();
  await expect(btn("delete")).toBeEnabled();
  await page.evaluate(() => {
    window.fixture.versionReferenced = true;
  });
  await btn("delete").click();
  await btn("action-submit").click();
  await expect(page.getByText(/该版本仍在使用/)).toBeVisible();
  await expect(btn("version").locator("option")).toHaveCount(2);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

for (const enabled of [false, true])
  test(
    "project binding freezes the chosen default and explicitly opts into emotional versions: " +
      enabled,
    async ({ page }) => {
      const dialog = await openBinding(page, "&multiReference");
      await dialog
        .getByLabel("克隆模型")
        .selectOption({ label: "Other model" });
      const toggle = dialog.getByRole("checkbox", {
        name: /按情绪切换参考版本/,
      });
      await expect(toggle).not.toBeChecked();
      if (enabled) await toggle.check();
      await dialog
        .getByRole("button", { name: "确认应用", exact: true })
        .click();
      await expect(dialog.getByText(/已应用到所选目标/)).toBeVisible();
      const write = await page.evaluate(
        () =>
          window.fixture.calls.find((c) => c.command === "voice_binding_edit")
            ?.args,
      );
      expect(write.edit).toMatchObject({
        type: "bind_versions",
        model: "other",
        expected: 4,
        emotions: enabled,
      });
      expect(
        await page.evaluate(
          () => window.fixture.narratorBinding.cloneRoute.versions.mappings,
        ),
      ).toHaveLength(enabled ? 1 : 0);
    },
  );

test("a stale English reference editor must reload before another change", async ({
  page,
}) => {
  await page.setViewportSize({ width: 560, height: 680 });
  await page.goto(
    "/voices?fixture=desktop&library=library&personal=1&multiReference&locale=en&theme=light",
  );
  await page.getByRole("button", { name: /View voice .*山风/ }).click();
  const btn = (name) => page.getByTestId("reference-" + name);
  await btn("versions").click();
  await btn("version").selectOption("1");
  await btn("default").click();
  await page.evaluate(() => {
    window.fixture.versionConflict = true;
  });
  await btn("action-submit").click();
  await expect(page.getByText(/Reference versions changed/)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("versions-en.png") });
  await page.evaluate(() => {
    window.fixture.versionConflict = false;
  });
  await page.getByRole("button", { name: "Reload", exact: true }).click();
  await expect(page.getByText(/Reference versions changed/)).toHaveCount(0);
  await expect(btn("version")).toBeEnabled();
  expect(
    await page.evaluate(
      () =>
        window.fixture.calls.filter((c) => c.command === "edit_reference_set")
          .length,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("character center waits for confirmation before binding the mapped recordings", async ({
  page,
}) => {
  await page.goto(
    "/project/fixture-project?fixture=desktop&analysis=1&libraryNarrator=1&roleVoices=1&voiceAudition=1&multiReference",
  );
  await page.getByRole("button", { name: "工程角色", exact: true }).click();
  const model = page.getByRole("combobox", { name: "朗读模型" });
  await expect(model).toHaveCount(1);
  await model.selectOption("voxcpm/2b-q8_0");
  const toggle = page.getByRole("checkbox", { name: /按情绪切换参考版本/ });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(page.getByText(/其他语气使用默认版本/)).toBeVisible();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
  await page
    .getByRole("button", { name: "确认模型与版本", exact: true })
    .click();
  await expect
    .poll(() => page.evaluate(() => window.fixture.bindingWrites))
    .toBe(1);
  await expect(page.getByText(/当前已启用情绪映射/)).toBeVisible();
  expect(
    await page.evaluate(
      () => window.fixture.narratorBinding.cloneRoute.versions.mappings,
    ),
  ).toEqual([{ cue: "anger", version: "b".repeat(64) }]);
});

test("an oversized emotional recording disables mappings without blocking the default", async ({
  page,
}) => {
  const dialog = await openBinding(page, "&multiReference&longEmotion");
  await dialog.getByLabel("克隆模型").selectOption("qwen/1.7b-base");
  await expect(
    dialog.getByRole("checkbox", { name: /按情绪切换参考版本/ }),
  ).toBeDisabled();
  await expect(dialog.getByText(/Qwen 要求每个情绪版本/)).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "确认应用", exact: true }),
  ).toBeEnabled();
});

test("official recordings have no version editor or add target", async ({
  page,
}) => {
  await page.goto(
    "/voices?fixture=desktop&library=library&officialFixture=1&multiReference&inspectors=1&auditionForm&voiceAudition",
  );
  await page.getByRole("button", { name: "查看音色「晚钟」" }).click();
  await expect(page.getByTestId("reference-versions")).toHaveCount(0);
  await page.getByRole("link", { name: "文字设计", exact: true }).click();
  await expect(page.getByText("还没有候选音色", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("article").filter({ hasText: "山风候选" }),
  ).toHaveCount(0);
  await openCloneFromDesign(page);
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("library") === "library",
  );
  await page.getByTestId("reference-add").click();
  const choices = page.getByTestId("reference-target").locator("option");
  await expect(choices).toHaveText(["选择个人克隆音色", "山风"]);
  await page.getByTestId("reference-target").selectOption({ label: "山风" });
  await page.getByTestId("reference-parent").selectOption("0");
  await page.getByTestId("reference-label").fill("雨夜对白");
  const submit = page.getByTestId("reference-add-submit");
  await expect(submit).toHaveText("保存替换版本");
  await expect(submit).toBeDisabled();
  await page.getByTestId("reference-rights").check();
  await expect(submit).toBeEnabled();
});

test("a stale version cannot silently retain consent after rereading", async ({
  page,
}) => {
  const dialog = await openBinding(page, "&multiReference");
  await dialog.getByLabel("克隆模型").selectOption({ label: "Other model" });
  const toggle = dialog.getByRole("checkbox", { name: /按情绪切换参考版本/ });
  await toggle.check();
  await page.evaluate(() => {
    window.fixture.staleVersion = true;
  });
  const confirm = dialog.getByRole("button", { name: "确认应用", exact: true });
  await confirm.click();
  await expect(dialog.getByText(/音色已保存在音色库/)).toBeVisible();
  await page.evaluate(() => {
    window.fixture.staleVersion = false;
  });
  await dialog.getByRole("button", { name: "重新读取" }).click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
  await confirm.click();
  await expect(dialog.getByText(/已应用到所选目标/)).toBeVisible();
  expect(
    await page.evaluate(
      () => window.fixture.narratorBinding.cloneRoute.versions.mappings,
    ),
  ).toEqual([]);
});

test("clone keeps the direct save path usable without a default model", async ({
  page,
}) => {
  await page.setViewportSize({ width: 740, height: 650 });
  await reviewedDraft(page, "&cloneUnavailable=1");
  await expect(
    previewPanel(page).getByText("请选择可用的克隆模型。"),
  ).toBeVisible();
  await expect(previewButton(page)).toBeDisabled();
  await expect(previewModel(page)).toHaveText("选择模型");
  await save(page);
  const writes = await ipcCalls(
    page,
    "preview_voice_reference",
    "start_voice_job",
    "create_voice_reference_candidate",
    "save_voice_candidate",
    "voice_binding_edit",
  );
  expect(writes.map((c) => c.command)).toEqual([
    "create_voice_reference_candidate",
    "save_voice_candidate",
  ]);
  expect(writes[0].args).toMatchObject({
    audio: "staged-audio-1",
    transcript,
    name: "测试旁白",
    description: "低沉的声音",
    confirmed: true,
  });
  expect(writes[1].args.entry).toBe("setup");
  expect(await played(page)).toEqual([]);
});

test("only installed preset has no cloning support, download requires explicit confirmation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1180, height: 750 });
  await page.goto(
    route.replace("&auditionForm", "&cloneDownloads&listenDownload"),
  );
  await page.getByRole("button", { name: "导入音频", exact: true }).click();
  await review(page);
  const selector = previewModel(page);
  await expect(selector).toBeEnabled();
  await selector.click();
  await expect(page.getByRole("option", { name: /Kokoro/ })).toHaveCount(0);
  const choice = page.getByRole("option", { name: /OmniVoice/ });
  await expect(choice).toContainText("未下载");
  await choice.click();
  const download = previewPanel(page).getByRole("button", { name: /^下载/ });
  await expect(download).toBeVisible();
  await expect(saveButton(page)).toBeEnabled();
  await expect(previewButton(page)).toBeDisabled();
  await expect(saveButton(page)).toBeInViewport({ ratio: 1 });
  await expect(previewButton(page)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath("missing-model.png") });
  await download.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "取消" }).click();
  expect(await ipcCalls(page, "prepare_model")).toHaveLength(0);
  await download.click();
  await dialog.getByRole("button", { name: "开始准备" }).click();
  await expect(selector).toContainText("已就绪");
  await expect(previewButton(page)).toBeEnabled();
  const writes = await ipcCalls(
    page,
    "prepare_model",
    "voice_binding_edit",
    "start_voice_job",
  );
  expect(writes.map((c) => c.command)).toEqual(["prepare_model"]);
  expect(writes[0].args).toMatchObject({ backend: "omnivoice", model: "0.6b" });
  await saveButton(page).click();
  const inspector = page.locator('[data-slot="voice-inspector"]');
  await expect(
    inspector.getByText("已保存到音色库", { exact: true }),
  ).toBeVisible();
  await expect(
    inspector.getByRole("combobox", { name: "模型", exact: true }),
  ).toContainText("OmniVoice");
  await page.screenshot({ path: test.info().outputPath("saved-detail.png") });
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  await expect(
    inspector.getByText("已保存到音色库", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "查看音色「我的声音」" }).click();
  await expect(
    inspector.getByText("已保存到音色库", { exact: true }),
  ).toHaveCount(0);
});

test("only design candidates appear in design, even with an unreleased saved clone", async ({
  page,
}) => {
  await page.goto(
    "/voices/design?fixture=desktop&unattributedCandidate&inspectors&savedClone",
  );
  await expect(page.getByText("独立候选", { exact: true })).toBeVisible();
  await expect(page.getByText("山风候选", { exact: true })).toHaveCount(0);
  await expect(page.getByText("已入库的录音", { exact: true })).toHaveCount(0);
  await openCloneFromDesign(page);
  await expect(page.getByText("山风候选", { exact: true })).toBeVisible();
  await expect(page.getByText("已入库的录音", { exact: true })).toHaveCount(0);
  await expect(page.getByText("独立候选", { exact: true })).toHaveCount(0);
});
