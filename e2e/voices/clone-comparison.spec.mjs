import { expect, test } from "@playwright/test";

const route =
  "/voices/new?fixture=desktop&entry=setup&referenceRecovery&designCandidate&asrMissing&voiceAudition&auditionForm&auditionMedia&failComparison";

async function create(page, extra = "") {
  await page.goto(route + extra);
  await page.getByRole("button", { name: "选择参考音频" }).click();
  await expect(page.getByText("sample-1.wav", { exact: true })).toBeVisible();
  await page.getByLabel("音色名称").fill("测试旁白");
  await page.getByLabel("声音描述").fill("低沉的声音");
  await page.getByLabel("准确转写").fill("测试用的准确转写。");
  await page.getByRole("checkbox", { name: /我有权使用/ }).check();
  await page.getByRole("button", { name: "继续试听与保存" }).click();
  await expect(page.getByRole("article", { name: "测试旁白" })).toBeVisible();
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
  await page.evaluate(
    (url) => {
      window.__TAURI_INTERNALS__.convertFileSrc = () => url;
      window.previewAudio = [];
      const Original = window.Audio;
      window.Audio = function (...args) {
        const el = new Original(...args);
        window.previewAudio.push(el);
        return el;
      };
    },
    "data:audio/wav;base64," + wav.toString("base64"),
  );
}

test("two models share the confirmed recording, retry separately and count only playback", async ({
  page,
}) => {
  await page.setViewportSize({ width: 790, height: 690 });
  await create(page, "&theme=dark");
  await media(page);
  const panel = page.locator('[data-slot="candidate-audition-panel"]');
  for (const [label, fragment] of [
    ["原文复述", "准确转写"],
    ["小说旁白", "雨停了"],
    ["人物对白", "你来了"],
    ["情绪表达", "还好"],
  ]) {
    await panel.getByRole("button", { name: label }).click();
    await expect(panel.getByLabel("试听文本")).toHaveValue(
      new RegExp(fragment),
    );
  }
  await panel.getByLabel("试听文本").fill("这是两个模型的同一份文稿。");
  await expect(panel.getByLabel("同稿对比")).toBeHidden();
  await panel.getByText("模型与试听设置").click();
  await panel
    .getByLabel("同稿对比")
    .selectOption({ label: "Other model · CPU" });
  await panel.getByRole("button", { name: "生成两条试听" }).click();
  const jobs = page.locator('[data-slot="studio-job"]');
  await expect(jobs).toHaveCount(2);
  await expect(
    jobs.nth(1).getByRole("button", { name: "播放结果" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "打开试听配置" }).click();
  await panel.getByLabel("试听文本").fill("下一轮新文本。");
  await jobs.nth(1).getByRole("button", { name: "重新尝试" }).click();
  await expect(jobs).toHaveCount(3);
  const requests = await page.evaluate(() =>
    window.fixture.calls
      .filter((c) => c.command === "start_voice_job")
      .map((c) => c.args.request),
  );
  expect(requests[1]).toEqual({ ...requests[0], model: "other" });
  expect(requests[2]).toEqual(requests[1]);
  expect(requests[2].text).toBe("这是两个模型的同一份文稿。");
  const played = () =>
    page.evaluate(() =>
      window.fixture.calls
        .filter((c) => c.command === "mark_clone_preview_played")
        .map((c) => c.args.job),
    );
  expect(await played()).toEqual([]);
  await jobs
    .first()
    .getByRole("button", { name: /播放结果/ })
    .click();
  await expect.poll(played).toEqual([1]);
  await jobs
    .last()
    .getByRole("button", { name: /播放结果/ })
    .click();
  await expect.poll(played).toEqual([1, 3]);
  expect(
    await page.evaluate(
      () => window.previewAudio.filter((a) => !a.paused).length,
    ),
  ).toBe(1);
  await jobs.last().getByRole("button", { name: "更喜欢这条" }).click();
  await expect(jobs.last().getByText("当前偏好")).toBeVisible();
  await jobs.last().getByRole("button", { name: "满意", exact: true }).click();
  await jobs.last().getByLabel("评价原因").selectOption("natural");
  await jobs.last().getByRole("button", { name: "提交评价" }).click();
  await expect(jobs.last().getByText("已评价")).toBeVisible();
  await jobs.last().scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath("comparison.png") });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await expect(page.getByText("已保存到音色库", { exact: true })).toBeVisible();
});

test("cancelling one comparison keeps its sibling playable and retries only the frozen request", async ({
  page,
}) => {
  await create(page, "&cancelComparison");
  await media(page);
  const panel = page.locator('[data-slot="candidate-audition-panel"]');
  await panel.getByLabel("试听文本").fill("雨停了，列车进站了。");
  await expect(panel.getByLabel("同稿对比")).toBeHidden();
  await panel.getByText("模型与试听设置").click();
  await panel
    .getByLabel("同稿对比")
    .selectOption({ label: "Other model · CPU" });
  await panel.getByRole("button", { name: "生成两条试听" }).click();
  const jobs = page.locator('[data-slot="studio-job"]');
  await expect(jobs).toHaveCount(2);
  const cancelled = jobs.nth(1);
  await cancelled.getByRole("button", { name: "取消任务" }).click();
  await expect(cancelled).toHaveAttribute("data-state", "Cancelled");
  await expect(cancelled.getByRole("button", { name: /播放结果/ })).toHaveCount(
    0,
  );
  await jobs
    .first()
    .getByRole("button", { name: /播放结果/ })
    .click();
  await page.waitForFunction(() =>
    window.fixture.calls.some(
      (call) => call.command === "mark_clone_preview_played",
    ),
  );
  await page.getByRole("button", { name: "打开试听配置" }).click();
  await panel.getByLabel("试听文本").fill("这句还未提交。");
  await cancelled.getByRole("button", { name: "重新尝试" }).click();
  await expect(jobs).toHaveCount(3);
  await expect(jobs.nth(2)).toHaveAttribute("data-state", "Succeeded");
  const calls = await page.evaluate(() => window.fixture.calls);
  const argumentsFor = (command) =>
    calls.filter((call) => call.command === command).map((call) => call.args);
  expect(argumentsFor("cancel_voice_job")).toEqual([{ id: 2 }]);
  expect(
    argumentsFor("mark_clone_preview_played").map((args) => args.job),
  ).toEqual([1]);
  const requests = argumentsFor("start_voice_job");
  expect(requests[2].request).toEqual(requests[1].request);
  expect(requests[2].request.text).toBe("雨停了，列车进站了。");
});

test("favorite survives reload and can be deleted without creating an asset", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("button", { name: "生成试听", exact: true }).click();
  await page.getByRole("button", { name: "收藏试听" }).click();
  await page.getByRole("button", { name: "确认收藏" }).click();
  await expect(page.getByRole("button", { name: "已收藏" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.filter((c) => c.command === "save_voice_candidate"),
    ),
  ).toHaveLength(0);
  await page.reload();
  await page.getByRole("button", { name: /收藏的试听/ }).click();
  await media(page);
  await page.getByRole("button", { name: /播放收藏/ }).click();
  await page.waitForFunction(() =>
    window.previewAudio.some((a) => a.currentTime > 0),
  );
  await page.screenshot({ path: test.info().outputPath("favorites.png") });
  await page.getByRole("button", { name: "删除收藏" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page.getByRole("button", { name: /收藏的试听/ })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => window.previewAudio.every((a) => a.paused)))
    .toBe(true);
});

test("a saved clone requires a separate book confirmation and replays a lost binding receipt", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByLabel("选择应用到的书籍").selectOption({ label: "山海之间" });
  await page.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
  await expect(dialog).toBeVisible();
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
  await create(page, "&longClone");
  const panel = page.locator('[data-slot="candidate-audition-panel"]');
  await panel.getByText("模型与试听设置").click();
  const model = panel.getByRole("combobox", { name: "模型", exact: true });
  const generate = panel.getByRole("button", { name: "生成试听", exact: true });
  await model.selectOption("moss/realtime-1.7b");
  const limit = panel.getByText(/当前模型需要 1 至 10 秒/);
  await expect(limit).toBeVisible();
  await expect(generate).toBeDisabled();
  await model.selectOption("moss/nano-candle");
  await expect(limit).toHaveCount(0);
  await expect(generate).toBeEnabled();
  await model.selectOption("qwen/1.7b-base");
  await expect(panel.getByText(/Qwen 需要 1 至 15 秒/)).toBeVisible();
  await expect(
    panel.getByRole("button", { name: "生成试听", exact: true }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await expect(page.getByText("已保存到音色库", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(() =>
      window.fixture.calls.some((c) => c.command === "start_voice_job"),
    ),
  ).toBe(false);
});

test("conflicting bindings leave the saved voice intact and require another confirmation", async ({
  page,
}) => {
  await create(page);
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByLabel("选择应用到的书籍").selectOption({ label: "山海之间" });
  await page.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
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
  await create(page, "&cloneRole");
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByLabel("选择应用到的书籍").selectOption({ label: "山海之间" });
  await page.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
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

test("returning from the project clone entry never writes a binding", async ({
  page,
}) => {
  await page.goto(
    "/project/fixture-project?fixture=desktop&section=characters&onboardingCompleted&auditionForm&referenceRecovery",
  );
  await page
    .getByRole("button", { name: "克隆音色", exact: true })
    .click({ timeout: 15000 });
  await expect(page.getByRole("tab", { name: "音色克隆" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("link", { name: /返回「旁白」，不更改声音/ }).click();
  await expect(
    page.getByRole("button", { name: "克隆音色", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

test("saving without playback recovers a lost receipt with the same candidate", async ({
  page,
}) => {
  await create(page);
  await page.evaluate(() => {
    window.fixture.loseCandidateSave = true;
  });
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByRole("button", { name: "读取候选「测试旁白」状态" }).click();
  await expect(
    page.getByText("当前候选已在音色库中，请核对后继续。"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "重试候选「测试旁白」的原操作" })
    .click();
  await expect(page.getByText("已保存到音色库", { exact: true })).toBeVisible();
  await expect(
    page.getByText("参考录音已保存，尚未验证合成效果。"),
  ).toBeVisible();
  const saves = await page.evaluate(() =>
    window.fixture.calls.filter((c) => c.command === "save_voice_candidate"),
  );
  expect(saves).toHaveLength(2);
  expect(saves[0].args.entry).toBe("setup");
  expect(saves[0].args).toEqual(saves[1].args);
  expect(await page.evaluate(() => window.fixture.bindingWrites)).toBe(0);
});

test("append replacement keeps the parent, is receipt-safe and never creates another voice", async ({
  page,
}) => {
  await create(page, "&personal=1&library=library");
  await page.getByTestId("reference-add").click();
  await page.getByTestId("reference-target").selectOption({ label: "山风" });
  await page.getByTestId("reference-parent").selectOption("0");
  await page.getByTestId("reference-label").fill("雨夜对白");
  const submit = page.getByTestId("reference-add-submit");
  await expect(submit).toBeDisabled();
  await page.getByTestId("reference-rights").check();
  await page.evaluate(() => {
    window.fixture.loseVersionReply = true;
  });
  await submit.click();
  await expect(page.getByText(/无法确认更改是否保存/)).toBeVisible();
  await submit.click();
  await expect(submit).toHaveCount(0);
  const calls = await page.evaluate(() =>
    window.fixture.calls.filter((c) =>
      ["edit_reference_set", "save_voice_candidate"].includes(c.command),
    ),
  );
  expect(calls).toHaveLength(2);
  expect(calls[0].args).toEqual(calls[1].args);
  expect(calls[0].args).toMatchObject({
    expected: 0,
    edit: { type: "add", label: "雨夜对白", parent: "a".repeat(64) },
  });
  await page
    .locator('[data-slot="page-heading"]')
    .getByRole("link", { name: "音色中心" })
    .click();
  await page.getByRole("tab", { name: "音色库", exact: true }).click();
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  await page.getByTestId("reference-versions").click();
  await expect(page.getByTestId("reference-version")).toHaveValue("0");
  await page.getByTestId("reference-version").selectOption("1");
  await expect(page.getByText(/替换自「原始旁白」/)).toBeVisible();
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
      await create(page, "&multiReference");
      await page.getByRole("button", { name: "保存到音色库" }).click();
      await page
        .getByLabel("选择应用到的书籍")
        .selectOption({ label: "山海之间" });
      await page.getByRole("button", { name: "去书中确认" }).click();
      const dialog = page.getByRole("dialog", { name: "确认应用音色" });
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
  await create(page, "&multiReference&longEmotion");
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByLabel("选择应用到的书籍").selectOption({ label: "山海之间" });
  await page.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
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
    "/voices?fixture=desktop&library=library&officialFixture=1&multiReference",
  );
  await page.getByRole("button", { name: "查看音色「晚钟」" }).click();
  await expect(page.getByTestId("reference-versions")).toHaveCount(0);
  await create(page, "&officialFixture=1&library=library");
  await page.getByTestId("reference-add").click();
  const choices = page.getByTestId("reference-target").locator("option");
  await expect(choices).toHaveText(["选择个人克隆音色", "山风"]);
});

test("a stale version cannot silently retain consent after rereading", async ({
  page,
}) => {
  await create(page, "&multiReference");
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await page.getByLabel("选择应用到的书籍").selectOption({ label: "山海之间" });
  await page.getByRole("button", { name: "去书中确认" }).click();
  const dialog = page.getByRole("dialog", { name: "确认应用音色" });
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

test("clone keeps the direct save path usable without a default model", async ({ page }) => {
  await page.setViewportSize({ width: 740, height: 650 });
  await create(page, "&cloneUnavailable=1");
  await expect(page.getByRole("heading", { name: "试听与保存" })).toBeFocused();
  await expect(page.getByText("暂无合适的默认模型，请手动选择。")).toBeVisible();
  const settings = page.getByRole("button", { name: /模型与试听设置/ });
  await expect(settings).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "生成试听", exact: true })).toBeDisabled();
  await settings.click();
  const model = page.getByRole("combobox", { name: "模型", exact: true });
  await model.selectOption("kokoro/other");
  await settings.click();
  await expect(settings).toContainText("Other model");
  await settings.click();
  await expect(model).toHaveValue("kokoro/other");
  await page.getByRole("button", { name: "重置试听配置" }).click();
  await expect(page.getByRole("button", { name: "生成试听", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "保存到音色库" }).click();
  await expect(page.getByText("已保存到音色库", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.some(c => c.command === "start_voice_job"))).toBe(false);
});
