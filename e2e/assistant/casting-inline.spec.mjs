import { openRightView } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

async function openCasting(page, extra) {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.addInitScript(() => {
    window.Audio = class extends EventTarget {
      paused = true;
      ended = false;
      currentTime = 0;
      duration = 2;
      load() {}
      removeAttribute() {}
      pause() {
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }
      play() {
        if (window.fixture.blockAutoplay) {
          window.fixture.blockedAuditions = (window.fixture.blockedAuditions ?? 0) + 1;
          return Promise.reject(new DOMException("Autoplay blocked", "NotAllowedError"));
        }
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
        return Promise.resolve();
      }
    };
  });
  await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&agentScenario=casting-card&castingDesign=1&auditionMedia=1&${extra}`);
  await page.evaluate(() => {
    window.__TAURI_INTERNALS__.convertFileSrc = (id) => `https://voice-audio.localhost/${encodeURIComponent(id)}`;
  });
  await openRightView(page, "assistant");
  const log = page.getByRole("log");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const result = log.locator("[data-casting-review]");
  const narrator = result.getByRole("button", { name: /^旁白/ });
  await narrator.click();
  return { input, result, narrator };
}

async function verifyBlindComparison(page, theme, testInfo) {
  const { result } = await openCasting(page, `castingBlind=1&theme=${theme}`);
  await result.getByRole("button", { name: "双样本盲听" }).press("Enter");
  const blind = result.getByRole("region", { name: "双样本盲听" });
  await blind.getByRole("textbox", { name: "盲听文本" }).fill("山风吹过松林。");
  await blind.getByRole("button", { name: "生成两段试听" }).click();
  await expect(blind.getByRole("button", { name: "试听 A" })).toBeEnabled();
  await expect(blind.getByRole("button", { name: "试听 B" })).toBeDisabled();
  await blind.getByRole("button", { name: "重试未完成样本" }).click();
  await expect(blind.getByRole("button", { name: "更喜欢 A" })).toBeDisabled();
  await expect(blind.getByText(/Heart|Bella/)).toHaveCount(0);
  await page.evaluate(() => { window.fixture.blockAutoplay = true; });
  await blind.getByRole("button", { name: "试听 A" }).click();
  const playA = blind.getByRole("button", { name: "试听 A" });
  await expect.poll(() => page.evaluate(() => window.fixture.blockedAuditions ?? 0)).toBeGreaterThan(0);
  await expect(playA).toBeEnabled();
  await expect(blind.getByRole("button", { name: "赞", exact: true })).toHaveCount(0);
  await expect(blind.getByRole("button", { name: "更喜欢 A" })).toBeDisabled();
  await page.evaluate(() => { window.fixture.blockAutoplay = false; });
  await playA.click();
  await expect(page.getByText("音色试听", { exact: true })).toHaveCount(0);
  await expect(blind.getByRole("button", { name: "赞", exact: true })).toHaveCount(1);
  await blind.getByRole("button", { name: "试听 B" }).click();
  await blind.getByRole("button", { name: "更喜欢 A" }).click();
  await expect(blind.getByText("Heart · Kokoro")).toBeVisible();
  await expect(blind.getByText("Bella · Kokoro")).toBeVisible();
  const dislike = blind.getByRole("button", { name: "踩", exact: true }).first();
  const like = blind.getByRole("button", { name: "赞", exact: true }).first();
  const likeGlyph = await like.locator("svg").innerHTML();
  const dislikeGlyph = await dislike.locator("svg").innerHTML();
  const rating = like.locator("..");
  const captureRating = async (name) => {
    await page.mouse.move(100, 60);
    await rating.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
    await rating.screenshot({ path: testInfo.outputPath(name), animations: "disabled" });
  };
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await expect(dislike).toHaveAttribute("aria-pressed", "false");
  await dislike.click();
  await expect(dislike).toHaveAttribute("aria-pressed", "true");
  expect(await dislike.locator("svg").innerHTML()).toBe(dislikeGlyph);
  await captureRating("rating-dislike.png");
  // 点踩原因是官方 Select：点开触发器再选项，核对显示文字与写下去的值。
  await blind.getByRole("combobox", { name: "点踩原因" }).click();
  await page.getByRole("option", { name: "读错或有杂音", exact: true }).click();
  await expect(blind.getByRole("combobox", { name: "点踩原因" })).toHaveText("读错或有杂音");
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(
    ({ command }) => command === "tts_comparison_rate"
  ).at(-1)?.args)).toMatchObject({ side: "a", rating: "pronunciation" });
  await dislike.click();
  await expect(dislike).toHaveAttribute("aria-pressed", "false");
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  expect(await like.locator("svg").innerHTML()).toBe(likeGlyph);
  await captureRating("rating-like.png");
  await blind.getByRole("button", { name: "发起新一轮盲听" }).click();
  await blind.getByRole("button", { name: "生成两段试听" }).click();
  await blind.getByRole("button", { name: "上一轮盲听" }).click();
  await expect(like).toHaveAttribute("aria-pressed", "true");
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  await blind.getByRole("button", { name: "下一轮盲听" }).click();
  await expect(blind.getByRole("button", { name: "重试未完成样本" })).toBeVisible();
  await blind.getByRole("button", { name: "上一轮盲听" }).click();
  await expect(like).toHaveAttribute("aria-pressed", "false");
  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter(({ command }) => command === "voice_binding_adopt_binding")).toHaveLength(0);
  const created = calls.find(({ command }) => command === "tts_comparison_create");
  await blind.getByRole("button", { name: "采用绑定" }).first().click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.find(
    ({ command }) => command === "voice_binding_adopt_binding"
  )?.args.source)).toEqual({
    kind: "comparison",
    comparisonId: created.args.request.id,
    side: "a",
  });
}

for (const theme of ["light", "dark"]) {
  test(`blind comparison recovers a failed side and shows saved rating (${theme})`, async ({ page }, testInfo) => {
    await verifyBlindComparison(page, theme, testInfo);
  });
}

for (const locale of ["zh", "en"]) {
  test(`character center shows binding state and voice shortcuts (${locale})`, async ({ page }, testInfo) => {
    const english = locale === "en";
    await page.setViewportSize({ width: english ? 1024 : 1440, height: english ? 680 : 900 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&agentScenario=casting-card&castingDesign=${english ? "1" : "only"}&locale=${locale}&theme=${english ? "dark" : "light"}`);
    await page.evaluate(() => {
      window.fixture.castBindings = [{
        target: { kind: "narrator" }, revision: 1, bindingId: "manual-narrator",
        voice: { kind: "preset", backend: "kokoro", model: "nano", voice: "weiguo" },
        origin: { origin: "manual" }, validity: "valid", updatedAt: "",
      }];
    });
    await page.getByRole("button", { name: english ? "Project characters" : "工程角色", exact: true }).click();
    const directory = page.locator('[data-slot="character-directory"]');
    await expect(directory.getByRole("button", { name: /kokoro \/ nano \/ weiguo/ })).toBeVisible();
    await expect(directory.getByRole("button", { name: english ? /阿岚.*Not bound/ : /阿岚.*未绑定/ })).toBeVisible();
    await expect(directory.getByText(english ? "To review" : "待审", { exact: true })).toHaveCount(0);
    await openRightView(page, "assistant");
    const welcome = page.locator('[data-slot="casting-suggestions"]');
    const bind = english ? "Suggest voices to bind" : "推荐绑定音色";
    const design = english ? "Design voices with AI" : "AI 设计音色";
    await expect(welcome.getByRole("button", { name: bind, exact: true })).toBeInViewport();
    await expect(welcome.getByRole("button", { name: design, exact: true })).toBeInViewport();
    await expect(page.locator('[data-slot="chapter-suggestions"]')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("character-assistant.png"), animations: "disabled" });

    const input = page.getByRole("textbox", { name: english ? "Project question or additional details" : "工程问题或补充说明" });
    const tasks = page.getByRole("listbox", { name: english ? "Assistant commands" : "助手命令" });
    await input.fill("/");
    await expect(tasks.getByRole("option")).toHaveText([
      /\/analyze$/,
      /\/emotion$/,
      /\/split$/,
      `${bind}/cast`,
      `${design}/design-voices`,
    ]);
    await expect(tasks).toBeInViewport({ ratio: 1 });
    await tasks.screenshot({ path: testInfo.outputPath("character-assistant-commands.png"), animations: "disabled" });
    await input.press("Escape");
    await expect(tasks).toBeHidden();
    await expect(input).toBeFocused();
    await input.fill("");
    if (english) {
      await welcome.getByRole("button", { name: bind, exact: true }).click();
    } else {
      await input.fill("/design-voices");
      await expect(tasks.getByRole("option")).toHaveCount(1);
      await expect(tasks.getByRole("option")).toContainText(design);
      await input.press("Enter");
    }

    const result = page.getByRole("log").locator("[data-casting-review]");
    await expect(result).toBeVisible();
    if (!english) {
      await result.getByRole("button", { name: /^旁白.*设计草稿/ }).click();
      await expect(result.getByRole("button", { name: "编辑设计草稿", exact: true })).toBeVisible();
    }
    await expect(directory.getByText(english ? "To review" : "待审", { exact: true })).toHaveCount(0);
    const calls = await page.evaluate(() => window.fixture.calls);
    const requests = calls.filter(({ command }) => command === "agent_start");
    expect(requests).toHaveLength(1);
    expect(requests[0].args.request.workspaceContext).toMatchObject({ action: "cast", chapterId: null });
    expect(requests[0].args.request.input.messages.at(-1).content).toContain(
      english ? "existing catalog for the unbound characters and narrator" : "设计新音色，提供设计草稿供我审阅",
    );
    expect(calls.some(({ command }) => ["voice_binding_edit", "voice_binding_adopt_binding", "casting_adopt_design"].includes(command))).toBe(false);
  });
}

test("manual design generates, auditions, saves and binds beside the original casting result", async ({ page }) => {
  const { input, result, narrator } = await openCasting(page, "voiceAudition=1&designCandidate=1&queuedAuditions=1");
  const editor = result.getByRole("button", { name: "编辑设计草稿" });
  await editor.press("Enter");
  const form = result.getByRole("form", { name: "为「旁白」设计音色" });
  await expect(form.getByLabel("声音描述")).toHaveValue("沉稳的叙述声");
  await form.getByLabel("音色名称").fill("会话旁白候选");
  await expect(input).toBeInViewport();
  await form.getByRole("button", { name: "生成音色候选" }).click();
  await expect(form).toBeHidden();
  const progress = result.locator('[data-slot="studio-job"]');
  await expect(progress).toHaveAttribute("data-state", "Running");
  await expect(progress.getByRole("status")).toHaveText("生成音频中");
  const candidate = result.locator('[data-slot="casting-design-candidate"]');
  await expect(candidate).toHaveCount(0);
  await page.evaluate(() => window.fixture.finishAudition(1));
  await expect(candidate.getByText("会话旁白候选", { exact: true })).toBeVisible();
  await expect(progress).toHaveCount(0);
  await expect(input).toBeInViewport();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator('[data-slot="character-detail"]')).toHaveCount(0);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const waveform = commands.voiceAudioWaveform;
    commands.voiceAudioWaveform = () => {
      commands.voiceAudioWaveform = waveform;
      return Promise.reject(new Error("fixture read failed"));
    };
  });
  const beforePreview = await input.boundingBox();
  await candidate.getByRole("button", { name: "试听设计候选" }).click();
  const retryPreview = candidate.getByRole("button", { name: "重试试听" });
  await expect(retryPreview).toBeVisible();
  expect(await input.boundingBox()).toEqual(beforePreview);
  await retryPreview.click();
  await expect(candidate.getByRole("button", { name: "暂停" })).toBeVisible();
  await expect(page.getByText("音色试听", { exact: true })).toHaveCount(0);
  await narrator.click();
  await expect(candidate).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.some(
    ({ command, args }) => command === "voice_audio_lease" && !args.playing
  ))).toBe(true);
  await narrator.click();
  await expect(candidate).toHaveCount(1);
  await candidate.getByRole("button", { name: "保存到音色库" }).click();
  await candidate.getByRole("button", { name: "绑定到此目标" }).click();
  await expect(candidate.getByRole("status")).toHaveText("当前绑定");
  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter(({ command }) => command === "start_voice_job")).toHaveLength(1);
  expect(calls.find(({ command }) => command === "voice_binding_edit").args).toMatchObject({
    target: { kind: "narrator" }, edit: { type: "bind", voice: { kind: "library", id: "saved-design-1" } },
  });
});

test("approved design audio can be played and adopted within the casting reply", async ({ page }) => {
  const { input, result, narrator } = await openCasting(page, "castingGenerated=1&castingLostReply=1");
  const preview = result.locator('[data-slot="casting-generated-preview"]');
  await preview.getByRole("button", { name: "试听设计候选" }).click();
  await preview.getByRole("button", { name: "暂停" }).click();
  await expect(preview.getByRole("button", { name: "试听设计候选" })).toBeVisible();
  await expect(input).toBeInViewport();
  await expect(page.getByText("音色试听", { exact: true })).toHaveCount(0);
  await preview.getByRole("button", { name: "确认入库并绑定" }).click();
  await expect(result.getByRole("alert")).toContainText("上次音色修改的结果尚未确认");
  await narrator.click();
  await expect(preview).toBeHidden();
  await narrator.click();
  await preview.getByRole("button", { name: "重试原操作" }).click();
  await expect(preview.getByRole("button", { name: "当前绑定" })).toBeDisabled();
  const calls = await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "casting_adopt_design"));
  expect(calls).toHaveLength(2);
  expect(calls[1].args).toEqual(calls[0].args);
});

test("a late casting preview cannot replace a newer playback selection", async ({ page }) => {
  const { result } = await openCasting(page, "castingGenerated=1&castingPreviewRace=1&audio=1");
  await page.evaluate(() => {
    const original = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
      if (command === "casting_preview_audio") {
        await new Promise((resolve) => { window.fixture.releasePreview = resolve; });
      }
      return original(command, args, options);
    };
  });
  const preview = result.locator('[data-slot="casting-generated-preview"]');
  const older = preview.getByRole("button", { name: "试听设计候选" });
  await older.click();
  await expect(older).toBeDisabled();
  const newer = result.getByRole("listitem").filter({ hasText: "库内少年" });
  await newer.getByRole("button", { name: "试听", exact: true }).click();
  await expect(newer.getByRole("button", { name: "暂停" })).toBeVisible();
  await page.evaluate(() => window.fixture.releasePreview());
  await expect(older).toBeEnabled();
  await expect(newer.getByRole("button", { name: "暂停" })).toBeVisible();
  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.some(({ command, args }) =>
    command === "voice_audio_lease" && args.id === "synthetic-casting-audio"
  )).toBe(false);
});
