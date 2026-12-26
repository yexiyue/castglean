import { chapterTask, expandChapterTrack } from "../chapter-task.mjs";
import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("chapter-cross-navigation", async ({ flowBrowser: browser }) => {
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(30000);
await page.addInitScript(() => {
  window.testAudio = [];
  window.Audio = class extends EventTarget {
    paused = true; currentTime = 0; src = ""; preload = "";
    constructor() { super(); window.testAudio.push(this); }
    load() { this.paused = true; this.currentTime = 0; }
    play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
    removeAttribute(name) { if (name === "src") this.src = ""; }
  };
});
const errors = []; page.on("pageerror", error => errors.push(error.message));
try {
  await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await (await chapterTask(page, "分析本章角色")).click();
  await page.locator("[data-segment-id]").first().waitFor();
  await (await chapterTask(page, "生成本章音频")).click();
  await expandChapterTrack(page);
  const track = page.getByRole("region", { name: "章节音频轨道" });
  await track.waitFor();
  await page.evaluate(() => { window.__TAURI_INTERNALS__.convertFileSrc = id => `https://chapter-audio.localhost/${id}`; });
  await track.locator('[data-unit-index="0"]').press("Shift+Enter");
  const bar = page.getByRole("region", { name: "章节播放控制" });
  await bar.getByRole("button", { name: "暂停", exact: true }).waitFor();
  await bar.getByRole("button", { name: "收起轨道", exact: true }).hover();
  await page.locator('[data-slot="tooltip-content"]').filter({ hasText: "收起轨道" }).waitFor();
  await page.setViewportSize({ width: 1024, height: 680 });
  const overflowFrames = await page.evaluate(async () => {
    const widths = [document.documentElement.scrollWidth - innerWidth];
    for (let frame = 0; frame < 8; frame++) {
      await new Promise(requestAnimationFrame);
      widths.push(document.documentElement.scrollWidth - innerWidth);
    }
    return widths;
  });
  assert.ok(overflowFrames.every((width) => width <= 0), `Horizontal overflow after resizing: ${overflowFrames.join(", ")}`);
  assert.equal(await bar.getByRole("button", { name: "暂停", exact: true }).isVisible(), true);
  assert.ok((await bar.boundingBox()).y + (await bar.boundingBox()).height <= 680);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator("[data-segment-id]").first().press("Enter");
  await page.getByRole("button", { name: "暂停此片段", exact: true }).click();
  await page.getByRole("button", { name: "继续播放此片段", exact: true }).click();
  await page.getByRole("button", { name: "暂停此片段", exact: true }).waitFor();
  await track.locator('[data-unit-index="1"]').click();
  assert.match(await page.evaluate(() => window.testAudio[0].src), /unit-0/);
  await page.evaluate(() => { window.fixture.audio.run.currentIndex = 3; window.fixture.audio.run.revision++; });
  await page.waitForTimeout(2200);
  assert.equal(await bar.count(), 1);
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await page.waitForFunction(() => window.fixture.calls.some(call => call.command === "chapter_audio_status" && call.args.chapterId === "chapter-1"));
  assert.equal(await bar.isVisible(), true);
  assert.match(await bar.innerText(), /山雨/);
  // 章名是左区的只读状态，连播队列入口是右侧的图标按钮。
  assert.equal(await bar.getByText("山雨", { exact: true }).first().evaluate(el => el.closest("button")), null);
  assert.equal((await bar.locator('[data-action="playback-queue"]').innerText()).trim(), "");
  await bar.getByRole("button", { name: "连播队列", exact: true }).click();
  const details = page.locator('[data-slot="playback-queue-panel"]');
  await details.getByRole("list").waitFor();
  assert.doesNotMatch(await details.innerText(), /山海之间|Metal|CPU|音色/);
  assert.match((await details.getByRole("listitem").first().innerText()).trim(), /^第1章 山雨\s+正在生成音频$/);
  assert.equal(await details.locator('button[aria-current="true"]').getAttribute("data-chapter-id"), "chapter-0");
  assert.equal(await details.getByRole("listitem").count(), 1);
  await page.keyboard.press("Escape");
  // 全书其他章节从左侧目录独立切播，无音频时在底栏状态区提示并保持原播放。
  await page.locator('[data-slot="chapter-directory-scroll"] button[data-action="directory-play-chapter"][data-chapter-id="chapter-1"]').click({ force: true });
  await bar.getByText("所选章节还没有可播放的音频").waitFor();
  assert.equal(await page.locator('[data-slot="chapter-directory-row"][data-playing="true"]').count(), 1);
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), false);
  await page.evaluate(() => { window.fixture.failAudioRead = true; });
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), false);
  await page.evaluate(() => { window.fixture.failAudioRead = false; });
  await page.getByRole("link", { name: "工程首页", exact: true }).click();
  assert.equal(await bar.isVisible(), true);
  await page.getByRole("navigation", { name: "应用导航" }).getByRole("link", { name: "音色中心", exact: true }).click();
  await page.getByRole("tab", { name: "音色库" }).click();
  await page.getByRole("button", { name: "查看音色「山风」" }).click();
  await page.getByRole("button", { name: "播放原始录音" }).click();
  await page.waitForFunction(() => typeof window.fixture.releaseVoiceLease === "function");
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), true);
  await page.keyboard.press("Escape");
  await bar.getByRole("button", { name: "继续播放", exact: true }).click();
  await page.evaluate(() => window.fixture.releaseVoiceLease());
  await page.waitForFunction(() => window.fixture.calls.some(call => call.command === "voice_audio_lease" && !call.args.playing));
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), false);
  const excerptsBefore = await page.evaluate(() => window.fixture.calls.filter(call => call.command === "chapter_analysis_excerpt").length);
  await bar.getByRole("button", { name: "返回播放位置" }).click();
  await page.waitForURL(/\/project\/fixture-project/);
  await page.locator('[data-segment-id]').first().waitFor();
  await page.waitForFunction(count => window.fixture.calls.filter(call => call.command === "chapter_analysis_excerpt").length > count, excerptsBefore);
  const located = await page.evaluate(() => ({ call: window.fixture.calls.filter(call => call.command === "chapter_analysis_excerpt").at(-1).args, range: window.fixture.audio.units[0].range }));
  assert.equal(located.call.chapterId, "chapter-0");
  assert.deepEqual(located.call.range, located.range);
  await page.locator('[data-source-row="0"]').first().waitFor({ state: "visible" });
  assert.equal(await bar.getByRole("button", { name: "暂停", exact: true }).isVisible(), true);
  await bar.getByRole("button", { name: "暂停", exact: true }).click();
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), true);
  await bar.getByRole("button", { name: "继续播放", exact: true }).click();
  assert.equal(await page.evaluate(() => window.testAudio[0].paused), false);
  await expandChapterTrack(page);
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await bar.getByRole("button", { name: "返回播放位置", exact: true }).waitFor();
  assert.equal(await bar.getByRole("button", { name: "查看", exact: true }).count(), 0);
  await page.evaluate(() => { window.fixture.audio.units[0].mediaId = null; });
  await page.waitForFunction(() => window.testAudio[0].src === "");
  assert.equal(await bar.isVisible(), true);
  await page.evaluate(() => { window.fixture.audio.units[0].mediaId = "unit-0"; });
  await page.getByRole("button", { name: "上一章", exact: true }).click();
  await track.locator('[data-unit-index="0"]').press("Shift+Enter");
  await bar.getByRole("button", { name: "暂停", exact: true }).waitFor();
  await page.getByRole("button", { name: "下一章", exact: true }).click();
  await page.evaluate(() => { window.fixture.audio.run.id = "replacement-run"; });
  await page.waitForFunction(() => window.testAudio[0].src === "");
  assert.equal(await bar.isVisible(), true);
  await page.evaluate(() => { window.fixture.audio.run.id = "audio-run"; });
  await page.getByRole("button", { name: "上一章", exact: true }).click();
  await track.locator('[data-unit-index="0"]').press("Shift+Enter");
  await bar.getByRole("button", { name: "暂停", exact: true }).waitFor();
 await page.getByRole("button", { name: "已打开的工程", exact: true }).click();
  await page.getByRole("button", { name: "关闭工程标签：山海之间" }).click();
  await bar.waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => window.testAudio[0].src), "");
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=en&theme=dark");
  await (await chapterTask(page, "Analyze chapter characters")).click();
  await (await chapterTask(page, "Generate chapter audio")).click();
  await expandChapterTrack(page);
  await page.locator('[data-unit-index="0"]').waitFor();
  await page.evaluate(() => { window.__TAURI_INTERNALS__.convertFileSrc = id => `https://chapter-audio.localhost/${id}`; });
  await page.locator('[data-unit-index="0"]').press("Shift+Enter");
  const englishBar = page.getByRole("region", { name: "Chapter playback controls" });
  await englishBar.getByRole("button", { name: "Pause", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.ok((await englishBar.boundingBox()).y + (await englishBar.boundingBox()).height <= 680);
  assert.deepEqual(errors, []);
  console.log("PASS cross-chapter and cross-route playback, return, read failure and project close");
} catch (error) {
  console.error("STATE", await page.locator("body").innerText(), await page.evaluate(() => ({ errors: window.fixture?.unexpected, calls: window.fixture?.calls.slice(-12), audio: window.testAudio?.map(item => ({ src: item.src, paused: item.paused })) })));
  throw error;
} finally { await browser.close(); }
});
