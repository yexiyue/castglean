import { expect, test } from "@playwright/test";

import { chapterTask } from "../chapter-task.mjs";

const workspace = "/project/fixture-project?fixture=desktop&analysis=1&audio=1";
const text = (locale, zh, en) => (locale === "zh" ? zh : en);

async function stubAudio(page) {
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
}

/** 播放栏三区的实测几何与控件分布：左区只读，主要收听动作居中。 */
const layout = (bar) => bar.evaluate((node) => {
  const rect = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const status = node.querySelector('[data-slot="playback-status"]');
  const actions = node.querySelector('[data-slot="playback-actions"]');
  return {
    bar: rect(node),
    play: rect(node.querySelector("[data-transport-primary]")),
    center: node.querySelector("[data-transport-primary]")?.textContent.trim(),
    statusText: status.textContent.trim(),
    statusControls: status.querySelectorAll("button, a, input, select, textarea, [role=button], [role=slider]").length,
    actions: [...actions.querySelectorAll("button")].map((button) => ({
      label: (button.getAttribute("aria-label") || button.textContent || "").trim(),
      ...rect(button),
      clipped: button.scrollWidth > button.clientWidth + 1,
    })),
  };
});

/** 播放键对齐底栏中线，底栏保持单行，右区没有任何控件被裁切。 */
function expectStableBar(state) {
  expect(Math.abs(state.play.x + state.play.width / 2 - (state.bar.x + state.bar.width / 2))).toBeLessThan(1);
  expect(state.bar.height).toBe(44);
  expect(state.statusControls).toBe(0);
  expect(state.actions.some((action) => action.clipped)).toBe(false);
}

async function holdFirstStart(page) {
  await page.evaluate(() => {
    const ipc = window.__TAURI_INTERNALS__;
    const invoke = ipc.invoke;
    ipc.invoke = async (command, args, options) => {
      if (command === "chapter_audio_start") {
        ipc.invoke = invoke;
        await new Promise((resolve, reject) => {
          window.finishStart = (ok) => ok ? resolve() : reject("busy");
        });
      }
      return invoke(command, args, options);
    };
  });
}

test("a late start after leaving the chapter cannot take over playback", async ({ page }) => {
  await stubAudio(page);
  await page.goto(workspace);
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await holdFirstStart(page);
  await bar.getByRole("button", { name: "开始听", exact: true }).click();
  const preparing = bar.getByRole("progressbar", { name: "正在准备收听" });
  await expect(preparing).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(preparing).toHaveCount(0);
  await page.evaluate(() => window.finishStart(true));
  await expect(bar.getByRole("progressbar", { name: /的生成进度/ })).toBeVisible();
  expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_audio_playback"))).toHaveLength(0);
});

test("a pending start belongs to its chapter and clears after failure", async ({ page }) => {
  await stubAudio(page);
  await page.goto(workspace);
  const bar = page.getByRole("region", { name: "章节播放控制" });
  const play = bar.getByRole("button", { name: "开始听", exact: true });
  const preparing = bar.getByRole("progressbar", { name: "正在准备收听" });
  await expect(play).toBeEnabled();
  await holdFirstStart(page);
  await play.click();
  await expect(preparing).toBeVisible();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await expect(preparing).toHaveCount(0);
  await page.getByRole("button", { name: "上一章", exact: true }).click();
  await expect(preparing).toBeVisible();
  await page.evaluate(() => window.finishStart(false));
  await expect(preparing).toHaveCount(0);
  await expect(play).toBeEnabled();
  await play.click();
  await expect(bar.getByRole("button", { name: "暂停", exact: true })).toBeVisible();
});

for (const locale of ["zh", "en"]) {
  for (const width of [1440, 900]) {
    test(`status stays read-only on the left while controls gather on the right (${locale}, ${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      await stubAudio(page);
      await page.goto(`${workspace}&locale=${locale}&theme=${locale === "zh" ? "light" : "dark"}`);
      const bar = page.getByRole("region", { name: text(locale, "章节播放控制", "Chapter playback controls") });
      await expect(bar).toBeVisible();

      // 空闲时章名、开始听、工具从左到右排列。
      const idle = await layout(bar);
      expect(idle.statusText).toContain("第1章 山雨");
      expect(idle.center).toBe(text(locale, "开始听", "Start listening"));
      expect(idle.actions.map((action) => action.label)).toEqual([
        text(locale, "睡眠定时", "Sleep timer"),
        text(locale, "连播队列", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
      ]);
      expectStableBar(idle);

      // 命令已发出、任务尚未受理，不能用禁用按钮代替进度。
      const play = bar.getByRole("button", { name: text(locale, "开始听", "Start listening"), exact: true });
      const label = text(locale, "正在准备收听", "Preparing playback");
      const preparing = bar.getByRole("progressbar", { name: label });
      await holdFirstStart(page);
      await play.click();
      await expect(play).toBeDisabled();
      await expect(preparing).toBeVisible();
      await expect(preparing).not.toHaveAttribute("aria-valuenow", /.+/);
      const waiting = await layout(bar);
      expect(waiting.statusText).toContain(label);
      expectStableBar(waiting);
      await page.evaluate(() => window.finishStart(true));
      // 边播边生成，同时保留播放时钟和进度，详情操作留在右区。
      await expect(bar.getByRole("button", {name: text(locale,"暂停","Pause"),exact:true})).toBeVisible();
      await expect(preparing).toHaveCount(0);
      expect(await page.evaluate(() => window.fixture.calls.filter(c => c.command === "chapter_audio_playback"))).toHaveLength(1);
      const generating = await layout(bar);
      expect(generating.statusText).toMatch(/0:00\s*\/\s*0:02/);
      expect(generating.actions.map((action) => action.label)).toEqual([
        text(locale, "停止生成", "Stop generating"),
        text(locale, "生成详情", "Generation details"),
        text(locale, "睡眠定时", "Sleep timer"),
        text(locale, "连播队列", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
        text(locale, "更多播放与制作操作", "More playback and production options"),
      ]);
      expectStableBar(generating);
    });

    test(`automatic casting stays available and missing voices appear only on inspection (${locale}, ${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      await page.goto(`${workspace}&locale=${locale}&theme=${locale === "zh" ? "light" : "dark"}`);
      await page.evaluate(() => {
        const item = { count: 1, line: 1, range: { start: 0, end: 1 }, characterId: "character-a", characterName: "阿岚", segmentId: "segment-1", detail: null };
        window.fixture.generationBlockers = [
          { ...item, kind: "missing_binding" },
          { ...item, kind: "missing_binding", characterId: "character-b", characterName: "小舟" },
        ];
      });
      await (await chapterTask(page, text(locale, "分析本章角色", "Analyze chapter characters"))).click();
      const bar = page.getByRole("region", { name: text(locale, "章节播放控制", "Chapter playback controls") });
      await bar.getByRole("button", { name: text(locale, "本书音频设置", "Book audio settings"), exact: true }).click();
      await page.getByRole("radio", { name: new RegExp(text(locale, "^多角色$", "^Multiple characters$")) }).check();
      await page.keyboard.press("Escape");

      // 自动选角不需要用户先确认，精修检查保留中性工具入口。
      await expect(bar).not.toContainText(/缺少音色|voice assignments missing/);
      await expect(bar.getByRole("button", {name:text(locale,"自动配音并播放","Assign voices and play")})).toBeEnabled();
      const state = await layout(bar);
      expect(state.center).toBe(text(locale, "自动配音并播放", "Assign voices and play"));
      expect(state.actions.map((action) => action.label)).toEqual([
        text(locale, "生成前检查", "Generation check"),
        text(locale, "睡眠定时", "Sleep timer"),
        text(locale, "连播队列", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
      ]);
      expectStableBar(state);

      expect(state.actions[0].width).toBeLessThan(48);
      expect(state.play.width).toBeGreaterThan(60);
      await bar.getByRole("button", { name: text(locale, "生成前检查", "Generation check"), exact: true }).press("Enter");
      const dialog = page.getByRole("dialog", { name: text(locale, "生成前检查", "Generation check") });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("heading", { name: text(locale, "缺少音色 2", "Missing voices 2") })).toBeVisible();
      await expect(dialog).not.toContainText(/项生成问题|generation issues? remaining/);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(bar.getByRole("button", { name: text(locale, "生成前检查", "Generation check"), exact: true })).toBeFocused();
    });
  }
}
