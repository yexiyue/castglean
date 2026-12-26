import { openRightView } from "../chapter-task.mjs";
import { expect, test } from "@playwright/test";

async function startNarration(page) {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await bar.getByRole("button", { name: "开始听" }).click();
  return bar;
}

test("chapter audio stays in chapter controls when opening a new assistant conversation", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.addInitScript(() => {
    window.Audio = class extends EventTarget {
      paused = true;
      load() {}
      removeAttribute() {}
      play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }
    };
  });
  const bar = await startNarration(page);
  await expect(bar.getByRole("button", {name:"暂停",exact:true})).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(bar.getByRole("progressbar")).toHaveCount(0);
  await expect(bar).not.toContainText("暂无音频");
  await openRightView(page, "assistant");
  const newSession = page.getByRole("button", { name: "新建会话", exact: true });
  await page.getByRole("button", { name: /^切换会话：/ }).click();
  await newSession.click();
  const log = page.getByRole("log");
  await expect(log.locator('[data-slot="chapter-suggestions"]').getByRole("button").first()).toBeVisible();
  await expect(log.locator('[data-chapter-audio-run]')).toHaveCount(0);
  await bar.getByRole("button",{name:"连播队列",exact:true}).click();
  await expect(page.locator('[data-slot="playback-queue-panel"]').getByRole("progressbar",{name:"「山雨」的生成进度"})).toHaveAttribute("aria-valuenow", "50");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "工程角色", exact: true }).click();
  await expect(page.locator('[data-slot="character-directory"]')).toBeVisible();
  await expect(bar.getByRole("button", { name: "查看", exact: true })).toHaveCount(0);
  const returnToPlayback = bar.getByRole("button", { name: "返回播放位置", exact: true });
  await expect(returnToPlayback).toBeEnabled();
  await returnToPlayback.click();
  await expect(page.locator('[data-slot="character-directory"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="source-scroll"]')).toBeVisible();
  await expect(page.getByRole("region", { name: "章节音频轨道" })).toHaveAttribute("data-run-id", "narrator-run");
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeEnabled();
  await expect(returnToPlayback).toHaveCount(0);
  await page.getByRole("button", { name: "工程角色", exact: true }).click();
  await expect(page.locator('[data-slot="character-directory"]')).toBeVisible();
  await expect(returnToPlayback).toBeEnabled();
  await returnToPlayback.click();
  await expect(page.locator('[data-slot="source-scroll"]')).toBeVisible();
  await expect(page.locator('[data-slot="character-directory"]')).toHaveCount(0);
  await openRightView(page, "assistant");

  await page.evaluate(() => {
    const { run, units } = window.fixture.audio;
    for (const unit of units) Object.assign(unit, {
      status: "done", mediaId: `unit-${unit.index}`, durationMs: 1000,
    });
    Object.assign(run, {
      status: "succeeded", stage: "finished", completedUnits: units.length,
      currentIndex: null, finalDurationMs: 4000, revision: run.revision + 1,
    });
  });
  const play = bar.getByRole("button", { name: "暂停", exact: true });
  await expect(play).toBeEnabled();
  await page.getByRole("button", { name: /^切换会话：/ }).click();
  await newSession.click();
  await expect(log.locator('[data-slot="chapter-suggestions"]').getByRole("button").first()).toBeVisible();
  await expect(log.getByRole("region", { name: "最近章节生成任务" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("new-conversation.png"), animations: "disabled" });
  await expect(play).toBeVisible();

  const calls = await page.evaluate(() => window.fixture.calls);
  expect(calls.filter(({ command }) => command === "chapter_audio_recent_tasks")).toHaveLength(0);
  expect(calls.filter(({ command }) => command === "chapter_audio_start")).toHaveLength(1);
  expect(calls.filter(({ command }) => command === "chapter_audio_playback").at(-1).args)
    .toMatchObject({ runId: "narrator-run", fromIndex: 0 });
});

test("locating an audio clip retries in the playback area without moving the reader", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const bar = await startNarration(page);
  await bar.getByRole("button", { name: "更多播放与制作操作", exact: true }).click();
  const clip = page.locator('[data-slot="audio-track-scroll"] [data-unit-index="0"]');
  await expect(clip).toBeVisible();
  await page.evaluate(() => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.locateReads = [];
    window.failLocate = true;
    window.__TAURI_INTERNALS__.invoke = (command, args, options) => {
      if (command === "chapter_analysis_excerpt") {
        window.locateReads.push(args);
        if (window.deferLocate) {
          return new Promise((_, reject) => {
            window.rejectLocate = () => reject("read_failed");
          });
        }
        if (window.failLocate) return Promise.reject("read_failed");
      }
      return invoke(command, args, options);
    };
  });
  const reader = page.locator('[data-slot="chapter-reader"]');
  const track = page.getByRole("region", { name: "章节音频轨道" });
  await expect.poll(async () => {
    const [section, toolbar, rail] = await Promise.all(
      [track, bar, page.locator('[data-slot="audio-track-scroll"]')].map((item) => item.boundingBox()),
    );
    return Math.abs(section.height - toolbar.height - rail.height - 1);
  }).toBeLessThan(2);
  const before = await reader.boundingBox();
  await clip.click();
  const feedback = page.locator('[data-slot="chapter-audio-footer"] [data-slot="workspace-read-failure"]');
  await expect(feedback.getByRole("alert")).toHaveText("无法定位这段原文。");
  await expect(reader.getByText(/操作未完成，请检查原位置/)).toHaveCount(0);
  expect(await reader.boundingBox()).toEqual(before);
  await page.screenshot({ path: testInfo.outputPath("locate-failure.png"), animations: "disabled" });

  await bar.getByRole("button", { name: "本书音频设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await expect(settings.locator('[data-slot="workspace-read-failure"]')).toHaveCount(0);
  await expect(feedback).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(settings).toBeHidden();

  await page.evaluate(() => { window.failLocate = false; });
  await feedback.getByRole("button", { name: "重试定位" }).press("Enter");
  await expect(feedback).toHaveCount(0);
  const reads = await page.evaluate(() => window.locateReads);
  expect(reads).toHaveLength(2);
  expect(reads[1]).toEqual(reads[0]);

  await page.evaluate(() => { window.failLocate = true; });
  await clip.click();
  await expect(feedback).toBeVisible();
  await page.evaluate(() => { window.deferLocate = true; });
  await page.locator('[data-slot="audio-track-scroll"] [data-unit-index="1"]').click();
  await page.waitForFunction(() => typeof window.rejectLocate === "function");
  await expect(feedback).toHaveCount(0);
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await page.evaluate(async () => {
    window.rejectLocate();
    await new Promise(requestAnimationFrame);
  });
  await expect(feedback).toHaveCount(0);
  await page.getByRole("button", { name: "上一章", exact: true }).click();
  await expect(feedback).toHaveCount(0);

});

test("the multi-role listening button uses host admission without sending chat", async ({page}) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&auditionForm=1");
  await page.getByRole("button", {name:"本书音频设置",exact:true}).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await settings.getByRole("radio",{name:"多角色",exact:true}).check();
  await settings.getByRole("button",{name:"分析角色并播放",exact:true}).click();
  await expect.poll(() => page.evaluate(() => window.fixture.calls
    .filter(call => call.command === "listening_batch_start")
    .map(call => call.args.request))).toEqual([
    expect.objectContaining({firstChapterId:"chapter-0", target:{kind:"multi_role_chapter"}}),
  ]);
  expect(await page.evaluate(() => window.fixture.calls.some(({command}) => command === "agent_start"))).toBe(false);
});
