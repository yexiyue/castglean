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

/** 播放栏三区的实测几何与控件分布：左区只读，操作全部落在右区。 */
const layout = (bar) => bar.evaluate((node) => {
  const rect = (element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  };
  const status = node.querySelector('[data-slot="playback-status"]');
  const actions = node.querySelector('[data-slot="playback-actions"]');
  return {
    bar: rect(node),
    play: rect(node.querySelector(".col-start-2 button:nth-child(2)")),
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

for (const locale of ["zh", "en"]) {
  for (const width of [1440, 900]) {
    test(`status stays read-only on the left while controls gather on the right (${locale}, ${width}px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 760 });
      await stubAudio(page);
      await page.goto(`${workspace}&locale=${locale}&theme=${locale === "zh" ? "light" : "dark"}`);
      const bar = page.getByRole("region", { name: text(locale, "章节播放控制", "Chapter playback controls") });
      await expect(bar).toBeVisible();

      // 空闲：左区只有一句说明，右区依次是主操作和播放器工具图标。
      const idle = await layout(bar);
      expect(idle.statusText).toContain(text(locale, "暂无音频", "No audio yet"));
      expect(idle.actions.map((action) => action.label)).toEqual([
        text(locale, "开始听", "Start listening"),
        text(locale, "播放列表", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
      ]);
      expectStableBar(idle);

      // 生成中：进度留在左区，停止键进入右区，播放键不移动。
      await bar.getByRole("button", { name: text(locale, "开始听", "Start listening"), exact: true }).click();
      await expect(bar.getByRole("progressbar")).toBeVisible();
      const generating = await layout(bar);
      expect(generating.statusText).toContain(text(locale, "生成中", "Generating"));
      expect(generating.actions.map((action) => action.label)).toEqual([
        text(locale, "停止生成", "Stop generating"),
        text(locale, "播放列表", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
        text(locale, "更多播放与制作操作", "More playback and production options"),
      ]);
      expectStableBar(generating);
    });

    test(`missing voices are described on the left and handled from the right (${locale}, ${width}px)`, async ({ page }) => {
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

      // 摘要是左区的只读状态；检查入口与主操作相邻，两条路径都在右区。
      const summary = bar.getByText(text(locale, "2 个配音对象缺少音色", "2 voice assignments missing"), { exact: true });
      await expect(summary).toBeVisible();
      expect(await summary.evaluate((element) => element.closest("button"))).toBeNull();
      await expect(bar.getByRole("button", { name: text(locale, "2 个配音对象缺少音色", "2 voice assignments missing"), exact: true })).toHaveCount(0);
      const state = await layout(bar);
      expect(state.actions.map((action) => action.label)).toEqual([
        text(locale, "生成前检查", "Generation check"),
        text(locale, "多角色朗读", "Listen with character voices"),
        text(locale, "播放列表", "Play queue"),
        text(locale, "本书音频设置", "Book audio settings"),
      ]);
      expectStableBar(state);

      // 窄窗口里次要入口先让位：英文文案约需两倍宽度，900px 时收成图标；主操作始终完整。
      expect(state.actions[0].width < 48).toBe(locale === "en" && width === 900);
      expect(state.actions[1].width).toBeGreaterThan(60);
      await bar.getByRole("button", { name: text(locale, "生成前检查", "Generation check"), exact: true }).press("Enter");
      const dialog = page.getByRole("dialog", { name: text(locale, "生成前检查", "Generation check") });
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(bar.getByRole("button", { name: text(locale, "生成前检查", "Generation check"), exact: true })).toBeFocused();
    });
  }
}
