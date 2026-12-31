import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";

import { chapterTask, expandChapterTrack, openRightView, rightPanelToggle } from "../chapter-task.mjs";

test("unanalysed chapters can explicitly select narration and collapse the active timeline", async ({ page }, testInfo) => {
  await page.addInitScript(() => {
    window.testAudio = [];
    window.Audio = class extends EventTarget {
      paused = true; currentTime = 0; src = "";
      constructor() { super(); window.testAudio.push(this); }
      load() { this.paused = true; this.currentTime = 0; }
      play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute() {}
    };
  });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制", exact: true });
  const produce = bar.getByRole("button", { name: "本书音频设置", exact: true });
  await expect(produce).toBeVisible();
  await expect(bar.getByRole("button",{name:"开始听",exact:true})).toBeVisible();
  await produce.click();
  await expect(page.getByRole("radio",{name:"单音色旁白"})).toBeChecked();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  const picker = page.getByRole("combobox", { name: "选择音色", exact: true });
  await picker.click();
  await page.getByRole("option", { name: /Heart/ }).click();
  await page.waitForFunction(() => window.fixture.calls.some((call) =>
    call.command === "chapter_audio_check" && call.args.input.mode === "narrator"));
  await expect(page.locator('[data-slot="combobox-content"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "本书音频设置" })).toBeHidden();
  await bar.getByRole("button", { name: "开始听" }).click();
  await expandChapterTrack(page);
  const track = page.getByRole("region", { name: "章节音频轨道" });
  await expect(track.locator("[data-unit-index]").first()).toBeVisible();
  await expect(track.locator("[data-unit-index] svg").first()).toBeVisible();
  await track.locator("[data-unit-index]").first().click();
  const starts = await page.evaluate(() => window.fixture.calls.filter((x) => x.command === "chapter_audio_start").map((x) => x.args.input.mode));
  expect(starts).toEqual(["narrator"]);
  expect(await page.evaluate(() => window.fixture.calls.filter((x) => x.command === "agent_start"))).toEqual([]);
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "收起轨道" }).click();
  await expect(track.locator("[data-unit-index]").first()).toBeHidden();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  const primary = bar.getByRole("button", { name: "暂停", exact: true });
  await primary.focus();
  const beforeError = await Promise.all([bar.boundingBox(), primary.boundingBox()]);
  await page.evaluate(() => window.testAudio[0].dispatchEvent(new Event("error")));
  const retry = bar.getByRole("button", { name: "重试播放" });
  await expect(bar.getByRole("status").filter({ hasText: "播放失败" })).toBeVisible();
  await expect(retry).toBeFocused();
  expect(await Promise.all([bar.boundingBox(), retry.boundingBox()])).toEqual(beforeError);
  await page.screenshot({ path: testInfo.outputPath("chapter-playback-retry.png"), animations: "disabled" });
  await retry.press("Enter");
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1024, height: 680 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
  await bar.getByRole("button", { name: "更多播放与制作操作" }).click();
  await expect(track.locator("[data-unit-index]").first()).toHaveAttribute("aria-pressed", "true");
  expect(await page.evaluate(() => window.testAudio.filter((item) => !item.paused).length)).toBe(1);

  const settings = bar.getByRole("button", { name: "本书音频设置", exact: true });
  await settings.click();
  // Production locks the editor. An external book preference change must
  // still leave the active run inspectable without rewriting that preference.
  await expect(page.getByRole("radio", { name: "多角色" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.evaluate(()=>window.fixture.changeBookAudio("fixture-project",{kind:"mode",value:"multi_role"}));
  await bar.getByRole("button", { name: "查看", exact: true }).click();
  await expect(bar.getByRole("button", { name: "停止生成", exact: true })).toBeVisible();

  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    for (const unit of units) {
      unit.status = "done";
      unit.mediaId = `narration-${unit.index}`;
      unit.durationMs = 1000;
    }
    Object.assign(run, { status: "succeeded", completedUnits: 4, finalDurationMs: 4000, currentIndex: null, revision: run.revision + 1 });
  });
  await expect(bar.getByRole("button", { name: "导出 WAV" })).toHaveCount(0);
  await settings.click();
  // Inspecting a running narration must preserve the book-wide choice.
  await expect(page.getByRole("radio", { name: "多角色" })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: "分析角色并播放" })).toBeEnabled();
  await settings.click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.keyboard.press("Escape");
  await expect(track).toHaveAttribute("data-run-id", "narrator-run");
  await expect(bar.getByRole("button", { name: "播放整章" })).toBeEnabled();
  expect(await page.evaluate(() => window.fixture.calls.filter((x) => x.command === "chapter_audio_start").length)).toBe(1);
});

test("playback marks the last clip and resumes at the gap without moving the bar", async ({ page }, testInfo) => {
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.setViewportSize({ width: 1110, height: 680 });
  await page.addInitScript(() => {
    window.testAudio = [];
    window.Audio = class extends EventTarget {
      paused = true;
      currentTime = 0;
      src = "";
      constructor() { super(); window.testAudio.push(this); }
      load() { this.paused = true; }
      play() {
        if (window.failNextChapterPlay) {
          window.failNextChapterPlay = false;
          return Promise.reject(new Error("media startup failed"));
        }
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute() { this.src = ""; }
    };
  });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await bar.getByRole("button", { name: "本书音频设置" }).click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.getByRole("combobox", { name: "选择音色", exact: true }).click();
  await page.getByRole("option", { name: /Heart/ }).click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "开始听" }).click();
  await expandChapterTrack(page);

  const rail = page.locator('[data-slot="audio-track-scroll"]');
  const clip = rail.locator('[data-unit-index="1"]');
  // Explicit playback after an interrupted listen retains manual gap controls.
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.evaluate(() => window.testAudio.find(item => !item.paused).dispatchEvent(new Event("error")));
  const seek = bar.getByRole("slider", { name: "播放进度" });
  await expect(bar.getByRole("button", { name: "重试播放" })).toBeVisible();
  await seek.press("End");
  await expect(seek).toHaveAttribute("aria-valuetext", /0:02 \/ 0:02/);
  await expect(bar.getByRole("button", { name: "重试播放" })).toBeVisible();
  // Explicitly start a manual session to exercise the non-following gap below.
  await clip.dblclick();
  await bar.getByRole("button", { name: "暂停", exact: true }).click();
  await seek.press("End");
  await expect(bar.getByRole("button", { name: "继续播放" })).toBeVisible();
  await expect(seek).toHaveAttribute("aria-valuetext", "0:02 / 0:02");
  expect(await page.evaluate(() => window.testAudio.every(item => item.paused))).toBe(true);
  await seek.press("Home");
  await bar.getByRole("button", { name: "继续播放" }).click();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await expect(rail).toBeVisible();
  const geometry = () => Promise.all([bar.boundingBox(), rail.boundingBox()]);
  const before = await geometry();
  const playCenter = async (name) => {
    const button = await bar.getByRole("button", { name, exact: true }).boundingBox();
    return [button.x + button.width / 2, button.y + button.height / 2];
  };
  const playingCenter = await playCenter("暂停");

  await page.evaluate(() => {
    const audio = window.testAudio.find((item) => !item.paused);
    audio.dispatchEvent(new Event("ended"));
    audio.dispatchEvent(new Event("ended"));
  });
  const skip = bar.getByRole("button", { name: "播放下一章" });
  await skip.click();
  await expect(skip).toHaveAccessibleDescription("所选章节还没有可播放的音频");
  await expect(bar.getByText("已播到第 2 段末尾")).toBeVisible();
  await expect(clip).toHaveAttribute("data-playback-stop", "true");
  await expect(clip).toHaveAccessibleDescription("播放在此段末尾停止");
  await expect(clip).toHaveCSS("outline-style", "solid");
  await expect(clip).toHaveCSS("outline-width", "2px");
  await expect(bar.getByRole("button", { name: "从这里继续" })).toHaveCount(0);
  expect(await geometry()).toEqual(before);
  expect(await playCenter("试听已生成片段")).toEqual(playingCenter);
  await page.screenshot({ path: testInfo.outputPath("playback-stop.png") });

  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(bar.getByText(/有后续片段暂不可播放/)).toBeVisible();
  await expect(bar.getByRole("button", { name: "从这里继续" })).toHaveCount(0);
  await page.getByRole("button", { name: "上一章", exact: true }).click();
  await expect(bar.getByText("已播到第 2 段末尾")).toBeVisible();
  await expect(clip).toHaveAttribute("data-playback-stop", "true");

  await page.evaluate(() => {
    const { units, run } = window.fixture.audio;
    Object.assign(units[3], { status: "done", mediaId: "unit-3", durationMs: 1000 });
    run.revision++;
  });
  await expect(rail.locator('[data-unit-index="3"]')).toHaveAttribute("data-clip-status", "ready");
  await expect(bar.getByRole("button", { name: "从这里继续" })).toHaveCount(0);
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.rejectGapProbe = true;
    window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
      if (window.rejectGapProbe && command === "chapter_audio_playback" &&
        args.clipOnly && args.fromIndex === 2) return Promise.reject("read_failed");
      return invoke(command, args, options);
    };
    const { units, run } = window.fixture.audio;
    Object.assign(units[2], { status: "done", mediaId: "unit-2", durationMs: 1000 });
    run.revision++;
  });
  const resume = bar.getByRole("button", { name: "从这里继续" });
  const retry = bar.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();
  await expect(resume).toHaveCount(0);
  await page.evaluate(() => { window.rejectGapProbe = false; });
  await retry.press("Enter");
  await expect(resume).toBeVisible();
  await expect(resume).toBeFocused();
  expect(await geometry()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath("playback-resume.png") });
  await page.evaluate(() => { window.failNextChapterPlay = true; });
  await resume.press("Enter");
  await expect(bar.getByRole("alert")).toHaveText("无法继续播放，请重试。");
  await expect(clip).toHaveAttribute("data-playback-stop", "true");
  expect(await geometry()).toEqual(before);
  await resume.press("Enter");
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeFocused();
  await expect(rail.locator('[data-unit-index="2"]')).toHaveAttribute("data-playback-state", "playing");
  await expect(clip).not.toHaveAttribute("data-playback-stop");
  expect(await page.evaluate(() => window.fixture.calls.filter(
    ({ command }) => command === "chapter_audio_playback",
  ).at(-1).args)).toMatchObject({ fromIndex: 2, clipOnly: false });
});

test("macOS chapter generation sends the selected device and can return to CPU", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1");
  const bar = page.getByRole("region", { name: "章节播放控制", exact: true });
  await bar.getByRole("button", { name: "本书音频设置", exact: true }).click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.getByRole("button", { name: /^合成设备/ }).click();
  const cpu = page.getByRole("radio", { name: "CPU", exact: true });
  const metal = page.getByRole("radio", { name: "Metal", exact: true });
  await expect(page.getByRole("radio", { name: "自动（推荐）" })).toBeChecked();
  await metal.check();
  await cpu.check();
  await expect(cpu).toBeChecked();
  await metal.check();
  await page.getByRole("combobox", { name: "选择音色", exact: true }).click();
  await page.getByRole("option", { name: /Heart/ }).first().click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "开始听" }).click();
  await expect.poll(() => page.evaluate(() =>
    window.fixture.calls.find(({ command }) => command === "chapter_audio_start")?.args.input.device
  )).toBe("metal");
});

test("generation recovery stays in the playback bar with the track collapsed", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await bar.getByRole("button", { name: "本书音频设置", exact: true }).click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.getByRole("combobox", { name: "选择音色", exact: true }).click();
  await page.getByRole("option", { name: /Heart/ }).click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "开始听" }).click();
  await expandChapterTrack(page);

  const progress = bar.getByRole("progressbar", { name: "生成进度" });
  await expect(progress).toHaveAttribute("aria-valuenow", "50");
  await expect(bar.getByText("生成中 2/4", { exact: true })).toBeVisible();
  await expect(bar.getByText("50%", { exact: true })).toHaveCount(0);
  const rail = page.locator('[data-slot="audio-track-scroll"]');
  await expect(rail.getByText("0:01", { exact: true })).toBeVisible();
  await expect(rail.getByText("0:02", { exact: true })).toBeVisible();
  await expect(rail.getByText("0:03", { exact: true })).toHaveCount(0);
  await bar.getByRole("button", { name: "收起轨道" }).click();
  await bar.getByRole("button", { name: "停止生成" }).click();
  const resume = bar.getByRole("button", { name: "继续生成", exact: true });
  await expect(resume).toBeVisible();
  await expect(page.getByRole("button", { name: "生成新版本", exact: true }).and(bar.getByRole("button"))).toHaveCount(0);
  await resume.click();
  await expect(progress).toBeVisible();
  await expect(bar.getByRole("button", { name: "更多播放与制作操作" })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter((call) => call.command === "chapter_audio_start").at(-1).args.request)).toEqual({ kind: "resume", run_id: "narrator-run" });

  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    Object.assign(run, { status: "failed", currentIndex: null, failedIndex: 2, error: "unit_synthesis_failed", revision: run.revision + 1 });
    units[2].status = "failed";
  });
  const retry = bar.getByRole("button", { name: "重试", exact: true });
  await expect(retry).toBeVisible();
  // 失败片段在左区说明，定位原文是右区的操作。
  await expect(bar.getByText("第 3 段失败", { exact: true })).toBeVisible();
  await bar.getByRole("button", { name: "定位原文", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls.some((call) => call.command === "chapter_analysis_excerpt" && call.args.range.start === window.fixture.audio.units[2].range.start))).toBe(true);

  await page.evaluate(() => { window.fixture.audio.arrangement.stale = true; });
  await expect(bar.getByRole("button", { name: "生成新版本", exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("short tracks fit on resize and label compressed clips with real boundary times", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await bar.getByRole("button", { name: "本书音频设置" }).click();
  await page.getByRole("radio", { name: "单音色旁白" }).check();
  await page.getByRole("combobox", { name: "选择音色" }).click();
  await page.getByRole("option", { name: /Heart/ }).click();
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "开始听" }).click();
  await expandChapterTrack(page);

  const rail = page.locator('[data-slot="audio-track-scroll"]');
  const clips = rail.locator("[data-unit-index]");
  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    for (const index of [4, 5]) units.push({ ...units[3], index });
    Object.assign(run, { unitCount: units.length, revision: run.revision + 1 });
  });
  await expect(clips).toHaveCount(6);
  const generating = rail.getByRole("button", { name: "正在生成…", exact: true });
  await expect(generating.getByText("正在生成…", { exact: true })).toBeVisible();
  expect((await generating.boundingBox()).width).toBeGreaterThanOrEqual(128);
  const geometry = () => clips.evaluateAll((nodes) => nodes.map((node) => {
    const { left, width } = node.getBoundingClientRect();
    return { left, width };
  }));
  const initial = await geometry();
  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    Object.assign(units[2], { status: "done", mediaId: "unit-2", durationMs: 30000 });
    Object.assign(run, { completedUnits: 3, currentIndex: 3, revision: run.revision + 1 });
  });
  await expect(rail.getByText("0:32", { exact: true })).toBeVisible();
  expect(await geometry()).toEqual(initial);

  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    const durations = [100, 1600, 30000, 2200, 2200, 2200];
    for (const unit of units) {
      Object.assign(unit, { status: "done", mediaId: `unit-${unit.index}`, durationMs: durations[unit.index] });
    }
    Object.assign(run, { status: "succeeded", completedUnits: units.length, currentIndex: null, revision: run.revision + 1 });
  });
  await expect(rail.getByText("0:00.1", { exact: true })).toBeVisible();
  await expect(rail.getByText("0:31.7", { exact: true })).toBeVisible();
  const wide = await geometry();
  expect(wide[0].width).toBe(68);
  expect(wide[2].width).toBe(240);
  await page.setViewportSize({ width: 1024, height: 680 });
  await expect.poll(async () => (await geometry())[3].width).toBeLessThan(wide[3].width);
  await expect.poll(() => rail.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
  await expect(rail.getByText("0:31.7", { exact: true })).toBeVisible();
});

test("generation checks group host blockers in a narrow workspace", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=en&theme=dark");
  await page.evaluate(() => {
    const item = {
      count: 1, line: 1, range: { start: 0, end: 1 },
      characterId: null, characterName: null, segmentId: "segment-1", detail: null,
    };
    window.fixture.generationBlockers = [
      { ...item, kind: "missing_binding" },
      { ...item, kind: "missing_binding", characterId: "character-a", characterName: "A Lan" },
      { ...item, kind: "unknown_attribution", count: 2 },
      { ...item, kind: "resource_not_ready", characterId: "character-a", characterName: "A Lan", detail: "moss/nano-candle（Missing）" },
    ];
  });
  await (await chapterTask(page, "Analyze chapter characters")).click();
  const bar = page.getByRole("region", { name: "Chapter playback controls" });
  await bar.getByRole("button",{name:"Book audio settings"}).click();
  await page.getByRole("radio",{name:"Multiple characters"}).check();
  await page.keyboard.press("Escape");
  // 个人收听可自动处理的事项仅在精修检查中展开，不妨碍直接开听。
  await expect(bar.getByText("4 issues before generation", { exact: true })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Assign voices and play" })).toBeEnabled();
  const check = bar.getByRole("button", { name: "Generation check", exact: true });
  await expect(check).toBeVisible();
  await expect(bar.getByRole("button", { name: "4 issues before generation", exact: true })).toHaveCount(0);
  await expect(bar.getByRole("button", { name: "Resolve 4 generation issues" })).toHaveCount(0);
  await expect(check).toHaveAttribute("aria-haspopup", "dialog");
  await expect(check).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("heading", { name: "Generation check" })).toBeHidden();
  await check.press("Enter");
  const inspector = page.getByRole("dialog", { name: "Generation check" });
  await expect(page.locator('[data-slot="chapter-playback-bar"] [aria-haspopup="dialog"][data-action="chapter-audio-check"]')).toHaveAttribute("aria-expanded", "true");
  await expect.poll(async () => {
    const box = await inspector.boundingBox();
    return box ? Math.max(Math.abs(box.x + box.width / 2 - 450), Math.abs(box.y + box.height / 2 - 340)) : Infinity;
  }).toBeLessThan(2);
  await expect(inspector.getByRole("heading", { name: "Missing voices 2" })).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Choose a voice for A Lan" })).toBeVisible();
  await expect(inspector.getByRole("button", { name: "Choose a voice for Narrator" })).toHaveCount(0);
  await expect(inspector.getByRole("heading", { name: "Speaker attribution 2" })).toBeVisible();
  await expect(inspector.getByRole("status")).toHaveText("1 generation issue remaining");
  await expect(inspector.getByRole("button", { name: "Locate and fix" })).toBeVisible();
  await expect(inspector.getByRole("link", { name: "Model Center" })).toHaveAttribute("href", "/models");
  await expect(inspector.getByText("A Lan’s model resources are not ready")).toBeVisible();
  await expect(inspector.getByText("moss/nano-candle", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
  expect(await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "chapter_audio_start"))).toEqual([]);
  await page.mouse.move(0, 0);
  await mkdir("src-tauri/target/workflow-simplification", { recursive: true });
  await page.screenshot({ path: "src-tauri/target/workflow-simplification/generation-check-small-en-dark.png" });
  await page.keyboard.press("Escape");
  await expect(inspector).toBeHidden();
  await expect(check).toBeFocused();
  await check.click();
  await inspector.getByRole("button", { name: "Project characters", exact: true }).click();
  await expect(inspector).toBeHidden();
  await expect(page.locator("[data-character-directory-row]").first()).toHaveAttribute("aria-current", "true");
});

for (const [locale, theme] of [["zh", "light"], ["en", "dark"]]) {
  test(`the assistant stays usable with the track open at 1024×680 (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1024, height: 680 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=${locale}&theme=${theme}`);
    const en = locale === "en";
    await (await chapterTask(page, en ? "Analyze chapter characters" : "分析本章角色")).click();
    await (await chapterTask(page, en ? "Generate chapter audio" : "生成本章音频")).click();
    const back = page.getByRole("button", { name: en ? "Back to AI assistant" : "返回 AI 助手", exact: true });
    if (await back.isVisible()) await back.click();
    else await openRightView(page, "assistant");

    const bar = page.locator('[data-slot="chapter-playback-bar"]');
    const rail = page.locator('[data-slot="audio-track-scroll"]');
    // The fixture advertises unit IDs without serving audio. The failed source remains recoverable.
    const play = bar.getByRole("button", { name: en ? "Retry playback" : "重试播放" });
    const reader = page.locator('[data-slot="chapter-reader"]');
    const log = page.getByRole("log");
    const input = page.getByRole("textbox", { name: en ? "Project question or additional details" : "工程问题或补充说明" });
    const send = page.getByRole("button", { name: en ? "Send" : "发送", exact: true });
    const draft = "Review the chapter\nCheck the narrator\nKeep the original wording";
    await expect(play).toBeVisible();
    await expect(rail).toHaveCount(0);
    const reply = log.locator('[data-slot="aui_assistant-message-root"]').first();
    await expect(reply).toBeVisible();
    await input.fill(draft);
    const centerOffset = async () => {
      const [button, playbackBar] = await Promise.all([play.boundingBox(), bar.boundingBox()]);
      return Math.abs(button.x + button.width / 2 - playbackBar.x - playbackBar.width / 2);
    };
    await expect.poll(centerOffset).toBeLessThan(2);
    const composer = input.locator("xpath=ancestor::form");
    const chatHeight = async () => (await composer.boundingBox()).y - (await log.boundingBox()).y;
    const collapsed = await chatHeight();
    const footer = page.locator('[data-slot="chapter-audio-footer"]');
    const collapsedBar = await footer.boundingBox();
    await page.screenshot({ path: testInfo.outputPath("collapsed.png") });

    await expandChapterTrack(page);
    await expect(rail).toBeVisible();
    await expect.poll(async () => collapsedBar.y - (await footer.boundingBox()).y).toBeGreaterThanOrEqual(80);
    await expect(input).toHaveValue(draft);
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(send).toBeEnabled();
    await expect.poll(centerOffset).toBeLessThan(2);
    const expanded = await chatHeight();
    const [inputBox, sendBox, timeline, logBox] = await Promise.all(
      [input, send, rail, log].map((item) => item.boundingBox()),
    );
    const barBox = await bar.boundingBox();
    expect(expanded).toBeGreaterThan(240);
    expect(collapsed - expanded).toBeLessThanOrEqual(130);
    expect(logBox.y + logBox.height).toBeLessThanOrEqual(barBox.y + 1);
    expect(sendBox.y + sendBox.height).toBeLessThanOrEqual(barBox.y);
    expect(timeline.height).toBeLessThanOrEqual(84);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
    console.log(`1024×680 ${locale}/${theme}: chat ${Math.round(collapsed)} → ${Math.round(expanded)}px, input ${Math.round(inputBox.height)}px, track ${timeline.height}px`);
    await page.screenshot({ path: testInfo.outputPath("expanded.png") });
    await bar.getByRole("button", { name: en ? "Collapse track" : "收起轨道" }).click();
    await expect(rail).toHaveCount(0);
    await expect(input).toHaveValue(draft);
    const rightPanel = page.getByRole("button", { name: en ? "Right panel" : "右侧面板", exact: true });
    const readerWidth = async () => (await reader.boundingBox()).width;
    const openWidth = await readerWidth();
    await rightPanel.click();
    await expect(input).toBeHidden();
    await expect.poll(async () => Math.abs((await bar.boundingBox()).width - await readerWidth())).toBeLessThan(2);
    await expect.poll(centerOffset).toBeLessThan(2);
    await rightPanel.click();
    await expect(input).toBeVisible();
    await expect.poll(async () => Math.abs(await readerWidth() - openWidth)).toBeLessThan(2);
    await expect.poll(centerOffset).toBeLessThan(2);
    await expect(input).toHaveValue(draft);

    await page.setViewportSize({ width: 1110, height: 680 });
    const fullBar = await bar.boundingBox();
    const directory = page.getByRole("button", { name: en ? "Directory" : "目录", exact: true });
    if ((await directory.getAttribute("aria-expanded")) === "false") await directory.click();
    await expect.poll(readerWidth).toBeLessThan(480);
    const assertBarPosition = async () => {
      const bounds = await bar.boundingBox();
      expect(bounds.x).toBe(fullBar.x);
      expect(bounds.width).toBe(fullBar.width);
      expect(bounds.height).toBe(fullBar.height);
    };
    await assertBarPosition();
    const progress = bar.getByText(en ? "Generating 2/4" : "生成中 2/4", { exact: true });
    await expect(progress).toBeVisible();
    expect(await progress.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(centerOffset).toBeLessThan(2);
    await directory.click();
    await expect(directory).toHaveAttribute("aria-expanded", "false");
    await assertBarPosition();
    await expect.poll(centerOffset).toBeLessThan(2);

    if (en) {
      await page.setViewportSize({ width: 1024, height: 680 });
      await directory.click();
      const resize = page.getByRole("separator", { name: "Resize directory" });
      await resize.press("End");
      await expect(resize).toHaveAttribute("aria-valuenow", "400");
      await page.evaluate(() => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        window.__TAURI_INTERNALS__.invoke = async (command, args, options) => {
          const result = await invoke(command, args, options);
          if (command === "chapter_audio_versions" && result.length === 1) {
            return [...result, { ...result[0], id: "older-run", adoption: "none" }];
          }
          return result;
        };
        const { run, units, arrangement } = window.fixture.audio;
        units.forEach((unit) => Object.assign(unit, {
          status: "done", mediaId: `unit-${unit.index}`, durationMs: 1000,
        }));
        Object.assign(run, { status: "succeeded", completedUnits: units.length,
          finalDurationMs: 4000, currentIndex: null, revision: run.revision + 1 });
        arrangement.stale = true;
      });
      const generate = bar.getByRole("button", { name: "Generate new version" });
      await expect(generate).toBeVisible();
      const version = bar.getByRole("button", { name: "Version", exact: true });
      await expandChapterTrack(page);
      await expect(version).toBeVisible();
      await version.click();
      await page.keyboard.press("Escape");
      const primary = play;
      await expect.poll(async () => {
        const [main, action, footer] = await Promise.all(
          [primary, generate, bar].map((locator) => locator.boundingBox()),
        );
        return action.x >= main.x + main.width &&
          action.x + action.width <= footer.x + footer.width &&
          Math.abs(main.x + main.width / 2 - footer.x - footer.width / 2) < 2;
      }).toBe(true);
      await expect(bar.getByRole("button", { name: "Collapse track" })).toBeInViewport();
    }
  });
}

for (const [locale, theme, rolesLabel] of [
  ["zh", "light", "工程角色"],
  ["en", "dark", "Project characters"],
]) {
  test(`character directory and production footer align with their panes (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1400, height: 820 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=${locale}&theme=${theme}`);
    await page.getByRole("button", { name: rolesLabel, exact: true }).click();
    const directory = page.locator('[data-slot="character-directory"]');
    const detail = page.locator('[data-slot="character-detail"]');
    const footer = page.locator('[data-slot="chapter-audio-footer"]');
    const narrator = directory.locator('[data-character-directory-row]').first();
    await expect(narrator).toHaveAttribute("aria-current", "true");
    await expect.poll(async () => {
      const [tree, body, bar, workspaceLeft] = await Promise.all([
        directory.boundingBox(),
        detail.boundingBox(),
        footer.boundingBox(),
        page.locator('[data-slot="chapter-reader"]').evaluate(
          (reader) => reader.parentElement.getBoundingClientRect().left,
        ),
      ]);
      return Math.max(
        Math.abs(tree.x - workspaceLeft),
        Math.abs(tree.x + tree.width - body.x),
        Math.abs(tree.x - bar.x),
        Math.abs(tree.y + tree.height - bar.y),
        Math.abs(body.x + body.width - bar.x - bar.width),
      );
    }).toBeLessThan(2);
    const textAlignment = await narrator.evaluate((row) => {
      const [title, binding] = row.querySelectorAll(".truncate");
      return {
        delta: Math.abs(title.getBoundingClientRect().left - binding.getBoundingClientRect().left),
        fits: binding.getBoundingClientRect().bottom <= row.getBoundingClientRect().bottom,
      };
    });
    expect(textAlignment).toEqual({ delta: 0, fits: true });
    await directory.locator('[data-character-directory-row]').nth(1).click();
    const chooseVoice = detail.getByRole("combobox", {
      name: locale === "zh" ? "选择音色" : "Choose voice",
      exact: true,
    });
    await detail.getByRole("button", {name: locale === "zh" ? "声音画像" : "Voice profile", exact: true}).click();
    const profile = detail.getByRole("textbox");
    await expect(chooseVoice).not.toHaveClass(/\bbg-primary\b/);
    const [action, field] = await Promise.all([chooseVoice.boundingBox(), profile.boundingBox()]);
    const design = await detail.getByRole("button", {
      name: locale === "zh" ? "设计新音色" : "Design a new voice",
      exact: true,
    }).boundingBox();
    expect(field.width).toBeLessThanOrEqual(672);
    const clone = await detail.getByRole("button", {
      name:locale==="zh"?"克隆音色":"Clone a voice",exact:true,
    }).boundingBox();
    expect(action.width).toBeLessThan(field.width);
    expect(clone.x).toBeCloseTo(action.x + action.width + 8, 0);
    expect(action.x).toBeCloseTo(field.x, 0);
    expect(action.y + action.height).toBeLessThan(field.y);
    expect(design.x).toBeGreaterThanOrEqual(clone.x + clone.width);
    expect(design.x + design.width).toBeLessThanOrEqual(field.x + field.width + 1);
    await page.screenshot({ path: testInfo.outputPath("character-center-wide.png") });

    await page.setViewportSize({ width: 900, height: 680 });
    await expect.poll(async () => {
      const [tree, body, bar] = await Promise.all([directory.boundingBox(), detail.boundingBox(), footer.boundingBox()]);
      return tree.y + tree.height <= body.y + 1 &&
        Math.abs(body.x - bar.x) < 2 &&
        Math.abs(body.width - bar.width) < 2 &&
        Math.abs(body.y + body.height - bar.y) < 2;
    }).toBe(true);
    await expect(footer.getByRole("button").first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("character-center-compact.png") });

    const role = directory.locator('[data-character-directory-row]').nth(1);
    const assistant = rightPanelToggle(page);
    const composer = page.getByRole("textbox", { name: locale === "zh" ? "工程问题或补充说明" : "Project question or additional details" });
    await profile.fill("Keep this character profile draft");
    await expect(assistant).toHaveAttribute("aria-expanded", "false");
    await assistant.click();
    await expect(assistant).toHaveAttribute("aria-expanded", "true");
    await expect(composer).toBeVisible();
    await expect.poll(async () => {
      const [body, input] = await Promise.all([detail.boundingBox(), composer.boundingBox()]);
      return body.x + body.width <= input.x;
    }).toBe(true);
    await expect(role).toHaveAttribute("aria-current", "true");
    await expect(profile).toHaveValue("Keep this character profile draft");
    await composer.fill("Keep this assistant draft");
    await page.setViewportSize({ width: 1400, height: 820 });
    await expect(role).toBeVisible();
    await expect(composer).toHaveValue("Keep this assistant draft");
    await page.screenshot({ path: testInfo.outputPath("character-center-with-assistant.png"), animations: "disabled" });
    await assistant.click();
    await expect(assistant).toHaveAttribute("aria-expanded", "false");
    await expect(role).toHaveAttribute("aria-current", "true");
    await expect(profile).toHaveValue("Keep this character profile draft");
    await assistant.click();
    await expect(composer).toHaveValue("Keep this assistant draft");
    expect(await page.evaluate(() => window.fixture.calls.filter(({ command }) => command === "agent_start"))).toEqual([]);
  });
}

test("mixed-model preflight identifies the incompatible role and shows the CPU plan after repair", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await page.evaluate(() => {
    window.fixture.generationBlockers = [{
      kind: "metal_unavailable", count: 1, line: 1,
      characterId: "character-a", characterName: "阿岚", segmentId: "segment-1",
      range: { start: 0, end: 1 }, detail: "moss/nano-candle",
    }];
    window.fixture.generationPlan = {
      unitCount: 4, narrationUnits: 2, characterCount: 1,
      models: [
        { backend: "kokoro", model: "1.1-zh-g2pw", device: "cpu" },
        { backend: "moss", model: "nano-candle", device: "cpu" },
      ],
    };
  });
  await (await chapterTask(page, "分析本章角色")).click();
  const bar = page.getByRole("region", { name: "章节播放控制", exact: true });
  await bar.getByRole("button",{name:"本书音频设置"}).click();
  await page.getByRole("radio",{name:"多角色"}).check();
  await page.keyboard.press("Escape");
  await expect(bar.getByText("1 项生成条件待处理", { exact: true })).toHaveCount(0);
  await bar.getByRole("button", { name: "生成前检查", exact: true }).click();
  const check = page.getByRole("dialog", { name: "生成前检查" });
  await expect(check.getByText("阿岚 的模型无法使用 Metal")).toBeVisible();
  await check.getByRole("button", { name: "切换到 CPU" }).click();
  await expect(check.getByText("kokoro/1.1-zh-g2pw · CPU / moss/nano-candle · CPU")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);
});
