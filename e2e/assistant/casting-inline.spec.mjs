import { openRightView } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

test("a free-form conversation can answer its own casting approval after switching sessions", async ({
  page,
}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&agentInterrupt=1&agentApproval=auto");
  await openRightView(page, "assistant");
  const input = page.getByRole("textbox", { name: "工程问题或补充说明" });
  await input.fill("先给我选角建议，想试听旁白。");
  await input.press("Enter");
  const switcher = page.getByRole("button", { name: /切换会话/ });
  const group = page.getByRole("group", { name: "试听方案" });
  await expect(group).toBeVisible();
  await expect(group.getByRole("checkbox")).toHaveCount(0);
  await group.getByRole("button", { name: "修改旁白的试听文本" }).click();
  await group.getByRole("textbox").fill("当前方案的试听草稿。");
  await group.getByRole("button", { name: "保存文本" }).click();
  await expect(page.getByText(/暂不支持回答/)).toHaveCount(0);
  await switcher.click();
  await page.getByRole("button", { name: "新建会话", exact: true }).click();
  await expect(group).toHaveCount(0);
  await switcher.click();
  await page.getByRole("option", { name: /待审批/ }).click();
  const approve = group.getByRole("button", { name: "生成 1 条试听" });
  await expect(approve).toBeFocused();
  await expect(group.getByText("当前方案的试听草稿。")).toBeVisible();
  await expect(approve).toBeEnabled();
  await group.getByRole("button", { name: "退回方案" }).click();
  await group.getByRole("button", { name: "确认退回" }).click();
  await expect(group).toHaveCount(0);
  await expect(page.getByRole("button", { name: "返回回答" })).toHaveCount(0);
});

async function openCasting(page, extra, details = true) {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.addInitScript(() => {
    window.Audio = class extends EventTarget {
      paused = true;
      ended = false;
      position = 0;
      seeks = 0;
      get currentTime() { return this.position; }
      set currentTime(next) { this.position = next; this.seeks++; }
      duration = new URLSearchParams(location.search).has("briefClip") ? 0.35 : 2;
      readyState = 4;
      volume = 0.65;
      constructor(src) {
        super();
        this.src = src;
        (window.auditionSources ??= []).push(this);
      }
      load() {}
      removeAttribute() {}
      pause() {
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }
      play() {
        this.starts = (this.starts ?? 0) + 1;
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
  const query = new URLSearchParams(extra);
  if (!query.has("castingDesign")) query.set("castingDesign", "1");
  await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&agentScenario=casting-card&auditionMedia=1&${query}`);
  await page.evaluate(() => {
    window.__TAURI_INTERNALS__.convertFileSrc = (id) => `https://voice-audio.localhost/${encodeURIComponent(id)}`;
  });
  await openRightView(page, "assistant");
  const log = page.getByRole("log");
  const input = page.getByRole("textbox", { name: /^(工程问题或补充说明|Project question or additional details)$/ });
  await input.fill("给角色配声音");
  await input.press("Enter");
  const result = log.locator("[data-casting-review]");
  const narrator = result.getByRole("button", { name: /^(旁白|Narrator)/ });
  if (details) await narrator.click();
  return { input, result, narrator };
}

test("an unapproved preset, comparison and design use the same frozen paragraph", async ({page}) => {
  const { result } = await openCasting(page, "castingBlind=1&castingParagraph=1&voiceAudition=1");
  const paragraph = "落叶".repeat(59) + "🪶这就是这一段。";
  const heart = result.locator("li").filter({hasText:"公开试听 A"}).last();
  await heart.getByRole("button", {name:"生成试听",exact:true}).click();
  await expect(heart.locator("[data-audition-text]")).toHaveText(paragraph);
  await expect(result.getByText("尚未批准此试听。")).toHaveCount(0);
  await expect(heart.getByRole("button",{name:"生成试听",exact:true})).toHaveCount(0);
  const requests = await page.evaluate(()=>window.fixture.calls.filter(c=>c.command==="start_voice_job").map(c=>c.args.request));
  expect(requests).toMatchObject([{text:paragraph, voice:{voice:"af_heart"}}]);
  await result.getByRole("button", {name:"双样本盲听"}).click();
  const text = result.getByRole("textbox", {name:"盲听文本"});
  await expect(text).toHaveValue("落叶".repeat(59)+"🪶这");
  await text.fill("可以改写这一句");
  await expect(text).toHaveValue("可以改写这一句");
  await result.getByRole("button",{name:"编辑设计草稿"}).click();
  await expect(result.getByLabel("试音文本",{exact:true})).toHaveValue(paragraph);
});

test("a missing frozen paragraph does not turn into an unrelated preset sample", async ({page}) => {
  const { result } = await openCasting(page, "castingBlind=1&castingParagraph=1&lostParagraph=1&voiceAudition=1");
  await expect(result.getByText("无法读取可用于试听的原文。")).toBeVisible();
  await expect(result.getByRole("button",{name:"生成试听",exact:true}).first()).toBeDisabled();
  await result.getByRole("button", {name:"双样本盲听"}).click();
  const create = result.getByRole("button",{name:"生成两段试听"});
  await expect(create).toBeDisabled();
  await result.getByRole("textbox", {name:"盲听文本"}).fill("重新指定的试听文本");
  await expect(create).toBeEnabled();
});

test("a blind comparison retains its labelled draft when the role is collapsed", async ({ page }) => {
  const { result, narrator } = await openCasting(page, "castingBlind=1&castingParagraph=1");
  const compare = result.getByRole("button", { name: "双样本盲听" });
  await compare.click();
  const text = result.getByRole("textbox", { name: "盲听文本" });
  await expect(text).toHaveAccessibleDescription("盲听使用本段前 120 个字");
  await text.fill("请保留这一段试音文字");
  await narrator.click();
  await expect(text).toBeHidden();
  await narrator.click();
  if (await compare.isVisible()) await compare.click();
  await expect(text).toHaveValue("请保留这一段试音文字");
  await result.getByRole("button", { name: "生成两段试听" }).click();
  await result.getByRole("button", { name: "发起新一轮盲听" }).click();
  await text.fill("下一轮也要保留");
  await narrator.click();
  await expect(text).toBeHidden();
  await narrator.click();
  await expect(text).toHaveValue("下一轮也要保留");
});

test("retrying a failed blind preview records only the successful playback", async ({ page }) => {
  const { result } = await openCasting(page, "castingBlind=1");
  await result.getByRole("button", { name: "双样本盲听" }).click();
  const blind = result.getByRole("region", { name: "双样本盲听" });
  await blind.getByRole("button", { name: "生成两段试听" }).click();
  await blind.getByRole("button", { name: "重试未完成样本" }).click();
  await blind.getByRole("button", { name: "试听 B" }).click();
  const vote = blind.getByRole("button", { name: "更喜欢 A" });
  await expect(blind.getByRole("button", { name: "赞", exact: true })).toHaveCount(1);
  await page.evaluate(() => { window.fixture.blockAutoplay = true; });
  await blind.getByRole("button", { name: "试听 A" }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.blockedAuditions)).toBe(1);
  await page.evaluate(() => {
    window.auditionSources.at(-1).dispatchEvent(new Event("error"));
    window.fixture.blockAutoplay = false;
  });
  await expect(vote).toBeDisabled();
  await blind.getByRole("button", { name: "重试试听" }).click();
  await expect(blind.getByRole("button", { name: "暂停" })).toBeVisible();
  await expect(vote).toBeEnabled();
});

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
    await expect(directory.getByRole("button", { name: /weiguo · nano/ })).toBeVisible();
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
      await expect(result.getByRole("region",{name:"旁白"})).toBeVisible();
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

test("a design-only suggestion keeps the first result visible and usable without model inventory", async ({ page }) => {
  const { result } = await openCasting(page, "castingDesign=only&voiceAudition=1&designCandidate=1&queuedAuditions=1", false);
  await result.getByRole("button", { name: "编辑设计草稿" }).click();
  const form = result.getByRole("form", { name: "为「旁白」设计音色" });
  await form.getByLabel("音色名称").fill("独立设计候选");
  await form.getByRole("button", { name: "生成音色候选" }).click();
  await expect(result.locator('[data-slot="studio-job"]')).toHaveAttribute("data-state", "Running");
  await page.evaluate(() => window.fixture.finishAudition(1));
  const candidate = result.locator('[data-slot="casting-design-candidate"]');
  await expect(candidate).toBeVisible();
  await page.evaluate(async () => {
    window.fixture.failModelRead = true;
    const { invalidateModelCache } = await import("/src/hooks/use-model-resources.ts");
    invalidateModelCache();
  });
  await expect(result.getByText("模型资源读取失败。")).toBeVisible();
  await expect(result.getByRole("button", { name: "编辑设计草稿" })).toBeDisabled();
  const save = candidate.getByRole("button", { name: "保存到音色库" });
  await expect(save).toBeEnabled();
  const play = candidate.getByRole("button", { name: "试听设计候选" });
  expect((await save.boundingBox()).y).toBeLessThan((await play.boundingBox()).y);
  await play.click();
  await expect(candidate.getByRole("button", { name: "暂停" })).toBeVisible();
  await save.click();
  await candidate.getByRole("button", { name: "绑定到此目标" }).click();
  await expect(candidate.getByRole("status")).toHaveText("当前绑定");
});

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
  const { input, result, narrator } = await openCasting(page, "castingGenerated=1&castingLostReply=1", false);
  const preview = result.locator('[data-slot="casting-generated-preview"]');
  await expect(preview.locator("[data-audition-text]")).toHaveText("批准时修改过的试听文本。");
  const save = preview.getByRole("button", { name: "确认入库并绑定" });
  const play = preview.getByRole("button", { name: "试听设计候选" });
  await expect(save).toBeVisible();
  expect((await save.boundingBox()).y).toBeLessThan((await play.boundingBox()).y);
  await preview.getByRole("button", { name: "试听设计候选" }).click();
  await preview.getByRole("button", { name: "暂停" }).click();
  await expect(preview.getByRole("button", { name: "试听设计候选" })).toBeVisible();
  await expect(input).toBeInViewport();
  await expect(page.getByText("音色试听", { exact: true })).toHaveCount(0);
  await preview.getByRole("button", { name: "确认入库并绑定" }).click();
  await expect(result.getByRole("alert")).toContainText("上次音色修改的结果尚未确认");
  await narrator.click();
  await expect(preview).toBeVisible();
  await narrator.click();
  await expect(result.getByRole("alert")).toContainText("上次音色修改的结果尚未确认");
  await preview.getByRole("button", { name: "重试原操作" }).click();
  await expect(preview.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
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
  const newer = result.getByRole("region",{name:"阿岚"}).getByRole("listitem").filter({ hasText: "库内少年" });
  await newer.getByRole("button", { name: "参考录音", exact: true }).click();
  await expect(newer.getByRole("button", { name: "暂停" })).toBeVisible();
  await page.evaluate(() => window.fixture.releasePreview());
  await expect(older).toBeEnabled();
  await expect(newer.getByRole("button", { name: "暂停" })).toBeVisible();
  const calls = await page.evaluate(() => window.fixture.calls);
  // Late media must be released without ever taking a playback lease.
  expect(calls.filter(({ command, args }) =>
    command === "voice_audio_lease" && args.id === "synthetic-casting-audio"
  ).map(({ args }) => args.playing)).toEqual([false]);
});

test("shared audition words appear once and the active timer does not move actions", async ({ page }) => {
  const { result } = await openCasting(page, "castingApprovedPreset=1&castingBlind=1&castingDuo=1", false);
  await expect(result.locator("[data-audition-text]")).toHaveText("在河边说一句晚安。");
  const rows = result.locator('[data-slot="casting-target"]');
  const play = rows.first().getByRole("button", { name: "试听", exact: true });
  const adopt = rows.first().getByRole("button", { name: "采用", exact: true });
  const before = await adopt.boundingBox();
  await expect(rows.first().getByRole("slider", { name: "播放进度" })).toBeDisabled();
  await expect(play.locator('[data-slot="audition-play"]')).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.some(
    (call) => call.command === "casting_preview_audio",
  ))).toBe(false);
  await play.click();
  await expect(rows.first().getByRole("button", { name: /暂停/ })).toBeVisible();
  await expect(rows.first().getByText(/0:00/)).toBeVisible();
  const seek = rows.first().getByRole("slider", { name: "播放进度" });
  await expect(seek).toBeVisible();
  await expect(rows.first().locator('[data-slot="slider-track"]')).toBeVisible();
  await expect(rows.first().locator('canvas')).toHaveCount(0);
  expect(await page.evaluate(() => window.auditionSources.at(-1).starts)).toBe(1);
  expect(await page.evaluate(() => window.auditionSources.at(-1).volume)).toBe(0.65);
  await seek.press("ArrowRight");
  await expect(seek).toHaveAttribute("aria-valuenow", "0.1");
  await seek.press("End");
  await expect(seek).toHaveAttribute("aria-valuenow", "2");
  await seek.press("Home");
  await expect(seek).toHaveAttribute("aria-valuenow", "0");
  const initialSeeks = await page.evaluate(() => window.auditionSources.at(-1).seeks);
  const track = await rows.first().locator('[data-slot="slider-control"]').boundingBox();
  await page.mouse.move(track.x + track.width * 0.1, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.74, track.y + track.height / 2, { steps: 6 });
  await page.evaluate(() => {
    const media = window.auditionSources.at(-1);
    media.position = 0.23;
    media.dispatchEvent(new Event("timeupdate"));
  });
  await expect(seek).toHaveAttribute("aria-valuetext", /^0:01\.[4-6] \/ 0:02\.0$/);
  expect(await page.evaluate(() => window.auditionSources.at(-1).seeks)).toBe(initialSeeks);
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.auditionSources.at(-1).seeks)).toBe(initialSeeks + 1);
  await expect.poll(() => page.evaluate(() => window.auditionSources.at(-1).currentTime)).toBeGreaterThan(1.3);
  await page.evaluate(() => document.documentElement.classList.toggle("dark"));
  await expect(rows.first().locator('[data-slot="slider-track"]')).toBeVisible();
  await expect(rows.first().locator('canvas')).toHaveCount(0);
  expect(await page.evaluate(() => window.auditionSources.at(-1).starts)).toBe(1);
  expect(await adopt.boundingBox()).toEqual(before);
  await rows.last().getByRole("button", { name: "试听", exact: true }).click();
  await expect(play).toBeVisible();
  await expect(seek).toBeDisabled();
  await expect(rows.last().getByRole("slider", { name: "播放进度" })).toBeEnabled();
  await expect(rows.last().getByRole("button", { name: /暂停/ })).toBeVisible();
});

test("a subsecond audition keeps a steady timeline while playing, scrubbing and pausing", async ({ page }) => {
  const { result } = await openCasting(page, "castingApprovedPreset=1&castingBlind=1&briefClip=1", false);
  await result.getByRole("button", { name: "试听", exact: true }).first().click();
  const player = result.locator('[data-slot="voice-inline-player"]').first();
  const seek = player.getByRole("slider", { name: "播放进度" });
  const line = player.locator('[data-slot="slider-track"]');
  const icon = player.locator('[data-slot="voice-play-button"] svg');
  await expect(player.locator(':scope > svg')).toHaveCount(0);
  await expect(icon).toHaveAttribute("data-slot", "audition-pause");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00.00 / 0:00.35");
  const before = await line.boundingBox();
  const original = await icon.boundingBox();
  for (const t of [0.01, 0.12, 0.29]) {
    await page.evaluate((seconds) => {
      const media = window.auditionSources.at(-1);
      media.position = seconds;
      media.dispatchEvent(new Event("timeupdate"));
    }, t);
    await expect(seek).toHaveAttribute("aria-valuenow", String(t));
    expect(await line.boundingBox()).toEqual(before);
    expect(await icon.boundingBox()).toEqual(original);
  }
  await result.getByRole("button", { name: /暂停/ }).click();
  await expect(player.getByRole("button", { name: "继续播放" })).toBeVisible();
  await expect(icon).toHaveAttribute("data-slot", "audition-play");
  expect(await icon.boundingBox()).toEqual(original);
  await seek.press("End");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00.35 / 0:00.35");
  await seek.press("ArrowLeft");
  await expect(seek).toHaveAttribute("aria-valuenow", "0.34");
  expect(await page.evaluate(() => window.auditionSources.at(-1).paused)).toBe(true);
  expect(await line.boundingBox()).toEqual(before);
  expect(await result.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("only the initiating card owns a recording shared by two results", async ({ page }) => {
  const { result } = await openCasting(page, "castingApprovedPreset=1&castingBlind=1&castingDuo=1&sharedRecording=1", false);
  const rows = result.locator('[data-slot="casting-target"]');
  for (const [activeIndex, idleIndex] of [[0, 1], [1, 0], [0, 1]]) {
    const row = rows.nth(activeIndex);
    const other = rows.nth(idleIndex);
    await row.getByRole("button", { name: "试听", exact: true }).click();
    await expect(row.getByRole("slider")).toBeEnabled();
    await expect(other.getByRole("slider")).toBeDisabled();
    await expect(row.getByRole("button", { name: /暂停/ })).toBeVisible();
  }
});

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`playback has its own bounded row across panel widths (${locale}, ${theme})`, async ({ page }, testInfo) => {
    const { result } = await openCasting(
      page,
      `castingApprovedPreset=1&castingBlind=1&castingDuo=1&locale=${locale}&theme=${theme}`,
      false,
    );
    const rows = result.locator('[data-slot="casting-target"]');
    const resize = page.getByRole("separator", { name: /^(调整右侧面板宽度|Resize right panel)$/ });
    const players = rows.locator('[data-slot="voice-inline-player"]');
    const play = (row) => row.getByRole("button", { name: /^(试听|Audition)$/ });
    const adopt = (row) => row.getByRole("button", { name: /^(采用|Adopt)$/ });
    const current = rows.first().getByRole("status").filter({ hasText: /当前绑定|Current binding/ });
    await adopt(rows.first()).click();
    await expect(current).toBeVisible();
    await expect(adopt(rows.first())).toHaveCount(0);
    await expect(adopt(rows.last())).toBeEnabled();
    await expect(players).toHaveCount(2);

    for (const [key, width] of [["End", "640"], ["Home", "320"]]) {
      await resize.press(key);
      await expect(resize).toHaveAttribute("aria-valuenow", width);
      const box = await players.evaluateAll((els) => els.map((el) => {
        const rect = el.getBoundingClientRect();
        return { x: rect.x, width: rect.width };
      }));
      expect(box[0]).toEqual(box[1]);
      expect(box[0].width).toBeLessThanOrEqual(272);
      for (const [index, action] of [current, adopt(rows.last())].entries()) {
        const rect = await action.boundingBox();
        expect(rect.y + rect.height).toBeLessThanOrEqual((await players.nth(index).boundingBox()).y);
      }
      const widths = [];
      for (const row of [rows.first(), rows.last()]) {
        await play(row).click();
        const slider = row.getByRole("slider");
        await expect(slider).toBeVisible();
        const timeline = row.locator('[data-slot="slider-track"]');
        await expect(timeline).toBeVisible();
        const { width } = await timeline.boundingBox();
        expect(width).toBeLessThanOrEqual(160);
        expect(width).toBeGreaterThan(70);
        widths.push(width);
        expect(await result.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      }
      expect(widths[0]).toBeCloseTo(widths[1]);
      await result.screenshot({ path: testInfo.outputPath(`casting-${width}.png`) });
    }
  });
}

test("approved edits stay beside the recording that uses them", async ({ page }) => {
  const { result } = await openCasting(
    page,
    "castingApprovedPreset=1&castingBlind=1&castingDuo=1&editedPreview=1",
    false,
  );
  const rows = result.locator('[data-slot="casting-target"]');
  await expect(rows.first().locator("[data-audition-text]")).toHaveText("在河边说一句晚安。");
  await expect(rows.last().locator("[data-audition-text]")).toHaveText("另一句试听。");
});

for (const state of ["holdModelList", "modelListFailure"]) {
  test(`existing recordings stay playable and adoptable during ${state}`, async ({ page }) => {
    const { result } = await openCasting(page, `castingApprovedPreset=1&castingBlind=1&${state}=1`);
    const row = result.getByRole("region", { name: "旁白" });
    await row.getByRole("button", { name: "试听", exact: true }).click();
    await expect(row.getByRole("button", { name: /暂停/ })).toBeVisible();
    await expect(row.getByRole("button", { name: "生成试听", exact: true })).toBeDisabled();
    await expect(row.getByText("此模型尚未就绪")).toHaveCount(0);
    if (state === "modelListFailure") {
      await expect(result.getByText("模型资源读取失败。")).toBeVisible();
    } else {
      await expect(result.getByText("正在读取模型目录…")).toBeVisible();
    }
    const adopt = row.getByRole("button", { name: "采用", exact: true }).first();
    await expect(adopt).toBeEnabled();
    await adopt.click();
    await expect(row.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
    if (state === "holdModelList") {
      await page.evaluate(() => window.fixture.releaseModelRead());
      await expect(row.getByRole("button", { name: "生成试听", exact: true })).toBeEnabled();
    }
    const actions = await page.evaluate(() => window.fixture.calls.filter((call) =>
      ["casting_preview_audio", "start_voice_job", "voice_binding_adopt_binding"].includes(call.command),
    ));
    expect(actions.map((call) => call.command)).toEqual(["casting_preview_audio", "voice_binding_adopt_binding"]);
    expect(actions.at(-1).args.source).toEqual({ kind: "preview", previewId: "cast-preview" });
  });
}

for (const [action, command] of [["采用", "voice_binding_adopt_binding"], ["采用画像", "voice_binding_adopt_profile"]]) {
  test(`a missing ${command} receipt replays only the original request`, async ({ page }) => {
    const { result, narrator } = await openCasting(page, "castingBlind=1&castingApprovedPreset=1");
    const row = result.getByRole("region", { name: "旁白" });
    await page.evaluate((command) => {
      const host = window.__TAURI_INTERNALS__;
      const invoke = host.invoke.bind(host);
      window.attempts = [];
      host.invoke = async (name, args, ...rest) => {
        if (name !== command) return invoke(name, args, ...rest);
        window.attempts.push(args);
        if (window.attempts.length === 1) throw new Error("reply lost");
        return { version: 1, projectId: args.projectId, revision: 2, resultId: null };
      };
    }, command);
    await row.getByRole("button", { name: action, exact: true }).first().click();
    await expect(row.getByRole("alert")).toContainText("结果尚未确认");
    await narrator.click();
    await row.getByRole("button", { name: "重试原操作" }).click();
    await expect(row.getByRole("alert")).toHaveCount(0);
    const attempts = await page.evaluate(() => window.attempts);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
  });
}

test("an approved directory recording is directly playable and retains its exact adoption source", async ({
  page,
}) => {
  const { result, narrator } = await openCasting(page, "castingApprovedPreset=1&castingBlind=1", false);
  const row = result.getByRole("region", { name: "旁白" });
  await expect(narrator).toHaveAttribute("aria-expanded", "false");
  await expect(row.getByText("Bella", { exact: true })).toBeVisible();
  await expect(row.getByText("Heart", { exact: true })).toHaveCount(0);
  await expect(row.locator("[data-audition-text]")).toHaveText("在河边说一句晚安。");
  await row.getByRole("button", { name: "试听", exact: true }).click();
  await expect(row.getByRole("button", { name: /暂停/ })).toBeVisible();
  await narrator.click();
  await expect(row.getByText("公开试听 A")).toBeVisible();
  await expect(row.getByRole("button", { name: /暂停/ })).toBeVisible();
  await narrator.click();
  await row.getByRole("button", { name: /暂停/ }).click();
  const actions = () =>
    page.evaluate(() =>
      window.fixture.calls.filter(({ command }) =>
        ["start_voice_job", "casting_preview_audio", "voice_binding_adopt_binding"].includes(command),
      ),
    );
  expect((await actions()).map((c) => c.command)).toEqual(["casting_preview_audio"]);
  await row.getByRole("button", { name: "采用", exact: true }).click();
  await expect(row.getByRole("status").filter({ hasText: "当前绑定" })).toBeVisible();
  expect((await actions()).at(-1).args).toMatchObject({
    runId: "cast-run",
    target: { kind: "narrator" },
    voice: { kind: "preset", voice: "af_bella" },
    source: { kind: "preview", previewId: "cast-preview" },
  });
});

test("uninstalled official suggestions cannot be adopted or disclose project details", async ({page}) => {
  const {result} = await openCasting(page, "missingOfficial=1&officialFixture=1");
  const missing = result.getByRole("region",{name:"待安装的官方音色"});
  await expect(missing).toContainText("海潮");
  await expect(missing.getByRole("button",{name:/采用|绑定/})).toHaveCount(0);
  await missing.getByRole("button",{name:"试听「海潮」"}).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.filter(c=>c.command.startsWith("official_voice_")).map(c=>[c.command,c.args]))).toEqual([["official_voice_preview",{id:"narrator-02"}]]);
  const link = missing.getByRole("link",{name:"查看安装选项"});
  await expect(link).toHaveAttribute("href",/officialId=narrator-02/);
  await expect(link).not.toHaveAttribute("href",/fixture-project|cast-run|character-a/);
});

test("a role with only uninstalled voices offers a preview and an install path before expansion", async ({ page }) => {
  const { result, narrator } = await openCasting(page, "missingOfficial=only&officialFixture=1&castingDesign=off", false);
  await expect(narrator).toHaveAttribute("aria-expanded","false");
  const lead = result.getByRole("region", { name: "待安装的官方音色" });
  await expect(lead.getByRole("button",{name:"试听「海潮」"})).toBeVisible();
  await expect(lead.getByRole("link",{name:"查看安装选项"})).toBeVisible();
  await expect(lead.getByRole("button",{name:/采用|绑定/})).toHaveCount(0);
  await narrator.press("Enter");
  await expect(lead).toHaveCount(1);
});
