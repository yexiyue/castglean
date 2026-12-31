import { chapterTask, expandChapterTrack } from "../chapter-task.mjs";
import { expect } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { test } from "../managed-browser.mjs";

test("chapter-audio-workbench", async ({ flowBrowser: browser }) => {
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
try {
 await page.goto("http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&audio=1");
 await (await chapterTask(page, "分析本章角色")).click();
 await page.locator("[data-segment-id]").first().waitFor();
 assert.ok(await page.locator('[data-source-line] [data-segment-id]').count() >= 4);
 await (await chapterTask(page, "生成本章音频")).click();
 const bar = page.getByRole("region", { name: "章节播放控制" });
 const stopGeneration = bar.getByRole("button", {name:"停止生成",exact:true});
 await stopGeneration.waitFor();
 const directory = page.getByRole("complementary", { name: "章节目录" });
 const assistant = page.getByRole("complementary", { name: "AI 助手与检查器" });
 const track = page.getByRole("region", { name: "章节音频轨道" });
 await assistant.waitFor();
 const assistantHeight = (await assistant.boundingBox()).height;
 const assertSharedFooter = () => expect(async () => {
   const [footer, tree, reader, inspector] = await Promise.all(
     [track, directory, page.locator('[data-slot="chapter-reader"]'), assistant].map((pane) => pane.boundingBox()),
   );
   assert.ok(Math.abs(footer.x - tree.x) <= 1);
   assert.ok(Math.abs(footer.x + footer.width - inspector.x - inspector.width) <= 1);
   for (const pane of [tree, reader, inspector]) {
     assert.ok(Math.abs(pane.y + pane.height - footer.y) <= 1);
   }
 }).toPass({timeout: 5000});
 await assertSharedFooter();
 await bar.getByRole("button",{name:"连播队列",exact:true}).click();
 const progress = page.getByRole("progressbar", {name:"生成进度"});
 assert.equal(await progress.getAttribute("aria-valuenow"), "50");
 assert.match(await progress.getAttribute("aria-valuetext"), /2\/4/);
 await page.keyboard.press("Escape");
 assert.equal(await track.locator('[data-unit-index]').count(), 0);
 await expandChapterTrack(page);
 assert.equal(await stopGeneration.isVisible(), true);
 await expect.poll(async () => (await assistant.boundingBox()).height).toBeLessThan(assistantHeight);
 await assertSharedFooter();
 await track.locator('[data-unit-index="3"]').waitFor();
 assert.equal(await track.locator('[data-unit-index]').count(), 4);
 assert.equal(await track.getByText("正在生成…", { exact: true }).count(), 1);
 assert.equal(await track.getByText("等待生成", { exact: true }).count(), 1);
 assert.equal(await track.getByRole("button", { name: "导出 WAV", exact: true }).count(), 0);
 await page.waitForFunction(() => {
   const bar = document.querySelector('[data-slot="chapter-playback-bar"]');
   const rail = document.querySelector('[data-slot="audio-track-scroll"]');
   return rail && bar && rail.getBoundingClientRect().top >= bar.getBoundingClientRect().bottom - 1;
 });
 await track.locator('[data-unit-index="0"]').click();
 await track.getByRole("button", { name: "片段 1 后的停顿", exact: true }).click();
 const seconds = page.getByRole("spinbutton", { name: "额外停顿（秒）" });
 await seconds.waitFor();
 await seconds.fill("0.8");
 await seconds.press("Tab");
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses[0].durationMs === 800);
 // Keyboard equivalent of boundary edge dragging.
 const firstEdge = track.getByRole("slider", { name: "片段 1 后的停顿时长" });
 assert.equal(await firstEdge.getAttribute("aria-valuemin"), "0");
 assert.equal(await firstEdge.getAttribute("aria-valuemax"), "10");
 assert.equal(await firstEdge.getAttribute("aria-valuenow"), "0.8");
 assert.match(await firstEdge.getAttribute("aria-valuetext"), /0\.01/);
 await firstEdge.press("ArrowRight");
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses[0].durationMs === 810);
 await page.evaluate(() => { window.fixture.failPause = true; });
 await seconds.fill("0.7");
 await seconds.press("Tab");
 await track.getByRole("alert").waitFor();
 assert.equal(await seconds.inputValue(), "0.7");
 await page.evaluate(() => { window.fixture.failPause = false; });
 await track.getByRole("button", { name: "重试停顿操作", exact: true }).click();
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses[0].durationMs === 700);
 await page.getByRole("button", { name: "撤销停顿修改", exact: true }).click();
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses[0].durationMs === 810);
 await track.getByRole("button", { name: "片段 2 后的停顿", exact: true }).click();
 await seconds.fill("0.5");
 await seconds.press("Enter");
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses.length === 2);
 await track.getByRole("button", { name: "片段 1 后的停顿", exact: true }).click();
 const grip = track.getByRole("slider", { name: "片段 1 后的停顿时长" });
 const box = await grip.boundingBox();
 await page.mouse.move(box.x + box.width / 2, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 14, box.y + 10, { steps: 4 }); await page.mouse.up();
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses.find((p) => p.afterIndex === 0).durationMs > 800);
 const saved = await page.evaluate(() => window.fixture.audio.arrangement.pauses.find((p) => p.afterIndex === 0).durationMs);
 const cancelBox = await grip.boundingBox();
 await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + 10); await page.mouse.down(); await page.mouse.move(cancelBox.x + 8, cancelBox.y + 10); await page.keyboard.press("Escape"); await page.mouse.up();
 assert.equal(await page.evaluate(() => window.fixture.audio.arrangement.pauses.find((p) => p.afterIndex === 0).durationMs), saved, "Escape abandons the resize preview");
 await page.getByRole("combobox", { name: "移动到片段之后", exact: true }).selectOption({ value: "2" });
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses.some((p) => p.afterIndex === 2));
 await page.getByRole("button", { name: "删除停顿", exact: true }).click();
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses.length === 1);
 await track.getByRole("button", { name: "片段 3 后的停顿", exact: true }).click();
 await page.getByRole("button", { name: "撤销停顿修改", exact: true }).click();
 await page.waitForFunction(() => window.fixture.audio.arrangement.pauses.length === 2);

 await page.evaluate(() => { const s = window.fixture.audio; for (const u of s.units) { u.status = "done"; u.mediaId = `unit-${u.index}`; u.durationMs = 1000; } s.run.status = "succeeded"; s.run.currentIndex = null; s.run.completedUnits = 4; s.run.revision++; });
 assert.equal(await track.getByRole("separator", { name: "调整音频轨道高度" }).count(), 0);
 assert.equal(await track.getByRole("button", { name: "从所选片段播放" }).count(), 0);
 const dir = "src-tauri/target/workbench-acceptance/audio-track";
 await mkdir(dir, { recursive: true });
 await page.screenshot({ path: `${dir}/zh-light.png` });
 await page.setViewportSize({ width: 1024, height: 680 });
 await page.screenshot({ path: `${dir}/zh-small.png` });
 assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
 for (const locale of ["zh", "en"]) for (const theme of ["light", "dark"]) for (const width of [1440, 1024]) {
   await page.setViewportSize({ width, height: width === 1024 ? 680 : 1000 });
   await page.goto(`http://localhost:1437/project/fixture-project?fixture=desktop&analysis=1&audio=1&locale=${locale}&theme=${theme}`);
   await (await chapterTask(page, locale === "en" ? "Analyze chapter characters" : "分析本章角色")).click();
   await page.locator("[data-segment-id]").first().waitFor();
   await (await chapterTask(page, locale === "en" ? "Generate chapter audio" : "生成本章音频")).click();
   await expandChapterTrack(page);
   await page.locator('[data-unit-index="3"]').waitFor();
   await page.evaluate(() => { const s = window.fixture.audio; for (const u of s.units) { u.status = "done"; u.mediaId = `unit-${u.index}`; u.durationMs = 1000; } s.run.status = "succeeded"; s.run.currentIndex = null; s.run.completedUnits = 4; s.run.revision++; });
   assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
   const rail = await page.locator('[data-slot="audio-track-scroll"]').boundingBox();
   assert.ok(rail && rail.height <= 84 && rail.x + rail.width <= width);
   await page.screenshot({ path: `${dir}/${locale}-${theme}-${width}.png` });
 }
 // A large plan keeps all units in host state but only visible clips in the DOM.
 await page.evaluate(() => {
   const state = window.fixture.audio, first = state.units[0];
   state.units = Array.from({ length: 10000 }, (_, index) => ({ ...first, index, status: index < 4 ? "done" : "pending", mediaId: index < 4 ? `unit-${index}` : null, durationMs: index < 4 ? 1000 : null }));
   state.run.unitCount = 10000; state.run.revision++;
 });
 await page.waitForTimeout(2200);
 assert.ok(await page.locator("[data-unit-index]").count() < 30, "long track is virtualized");
 await page.locator('[data-slot="audio-track-scroll"]').evaluate((node) => { node.dispatchEvent(new WheelEvent("wheel", { bubbles: true })); node.scrollLeft = 5000; node.dispatchEvent(new Event("scroll", { bubbles: true })); });
 await page.evaluate(() => { window.fixture.audio.run.currentIndex = 20; window.fixture.audio.run.revision++; });
 await page.waitForTimeout(2200);
 assert.equal(await page.locator('[data-slot="audio-track-scroll"]').evaluate((node) => node.scrollLeft), 5000, "generation updates preserve horizontal browsing position");
 const rail = page.locator('[data-slot="audio-track-scroll"]');
 const anchorIndex = await rail.evaluate((node) => {
   const start = node.getBoundingClientRect().left;
   const clip = Array.from(node.querySelectorAll("[data-unit-index]")).find(
     (button) => button.getBoundingClientRect().left >= start,
   );
   node.scrollLeft += clip.getBoundingClientRect().left - start + 12;
   return clip.dataset.unitIndex;
 });
 await page.evaluate(() => {
   const { units, run } = window.fixture.audio;
   for (const unit of units) Object.assign(unit, { status: "done", mediaId: `unit-${unit.index}`, durationMs: 3000 });
   Object.assign(run, { status: "succeeded", currentIndex: null, completedUnits: units.length, revision: run.revision + 1 });
 });
 await page.waitForFunction((index) => {
   const node = document.querySelector('[data-slot="audio-track-scroll"]');
   const clip = node?.querySelector(`[data-unit-index="${index}"]`);
   return !document.querySelector('[role="progressbar"]') &&
     clip?.getBoundingClientRect().width === 120 &&
     Math.abs(clip.getBoundingClientRect().left - node.getBoundingClientRect().left + 12) <= 1 &&
     node.scrollWidth > node.clientWidth;
 }, anchorIndex, { timeout: 15000 });
 assert.deepEqual(errors, []);
 console.log("PASS role source, generation placeholders, pause edit/drag/keyboard/undo/failure and small window");
} catch (e) { console.log("FAIL STATE", page.url(), await page.evaluate(() => ({ keys: Object.keys(window.fixture ?? {}), last: window.fixture?.calls?.slice(-4) }))); await page.screenshot({ path: "src-tauri/target/workbench-acceptance/audio-track/failure.png" }); throw e; } finally { await browser.close(); }
});

for (const theme of ["light", "dark"]) {
  test(`clip playback hierarchy, colors and interaction at 1024 px in ${theme} theme`, async ({ flowBrowser }) => {
    const page = await flowBrowser.newPage({ viewport: { width: 1024, height: 680 } });
    page.setDefaultTimeout(10000);
    await page.addInitScript(() => {
      window.Audio = class extends EventTarget {
        paused = true;
        currentTime = 0;
        src = "";
        load() { this.paused = true; this.currentTime = 0; }
        play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
        pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
        removeAttribute() {}
      };
    });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&audio=1&speakerDisplay=1&theme=${theme}`);
    await (await chapterTask(page, "分析本章角色")).click();
    await page.locator('[data-source-row="1"] [data-segment-id]').nth(1).waitFor();
    const speakers = page.locator('[data-source-row="1"] .source-speaker');
    await speakers.nth(1).waitFor();
    await (await chapterTask(page, "生成本章音频")).click();
    await page.getByRole("region", {name:"章节播放控制",exact:true}).getByRole("button", {name:"停止生成",exact:true}).waitFor();

    await speakers.evaluateAll(([first, second]) => {
      const { units, run, arrangement } = window.fixture.audio;
      const end = units[1].range.end;
      Object.assign(units[1], {
        targetKind: "character", characterId: "character-a", characterName: "阿岚",
        segmentId: first.dataset.segmentId,
        range: { start: units[1].range.start, end: Number(second.dataset.sourceByte) },
      });
      Object.assign(units[2], {
        targetKind: "character", characterId: "character-b", characterName: "小舟",
        segmentId: second.dataset.segmentId,
        range: { start: Number(second.dataset.sourceByte), end },
        status: "done", mediaId: "unit-2", durationMs: 1000,
      });
      units.push({ ...units[3], index: 4, status: "failed" });
      arrangement.pauses = [{ afterIndex: 0, durationMs: 1000 }];
      Object.assign(run, { unitCount: 5, completedUnits: 3, currentIndex: 3, revision: run.revision + 1 });
    });
    await expandChapterTrack(page);
    const rail = page.locator('[data-slot="audio-track-scroll"]');
    const clip = (index) => rail.locator(`[data-unit-index="${index}"]`);
    const first = clip(1), second = clip(2);
    await second.filter({ hasText: "小舟" }).waitFor();
    const colors = (locator) => locator.evaluate(el => {
      const style = getComputedStyle(el);
      return { speaker: style.getPropertyValue("--speaker-color").trim(), fill: style.backgroundColor };
    });
    for (const [index, coloredClip] of [[0, first], [1, second]]) {
      const sourceColor = (await colors(speakers.nth(index))).speaker;
      assert.ok(sourceColor);
      assert.equal((await colors(coloredClip)).speaker, sourceColor);
    }
    assert.notEqual((await colors(first)).fill, (await colors(second)).fill);
    assert.equal(await clip(0).getAttribute("data-speaker-color"), null);
    assert.equal(await clip(3).getAttribute("data-speaker-color"), null);
    assert.match(await clip(3).innerText(), /正在生成/);

    const fillFor = (locator, state) => locator.evaluate(async (el, state) => {
      const style = getComputedStyle(el);
      void style.backgroundColor;
      await Promise.all(el.getAnimations().map((animation) => animation.finished.catch(() => {})));
      const probe = document.createElement("span");
      const base = style.getPropertyValue("--clip-tint");
      const amount = style.getPropertyValue(state);
      probe.style.backgroundColor = `color-mix(in srgb, ${base} ${amount}, transparent)`;
      document.body.append(probe);
      const match = getComputedStyle(probe).backgroundColor === style.backgroundColor;
      probe.remove();
      return match;
    }, state);
    const tooltip = page.locator('[data-slot="audio-clip-tooltip"][data-open]:visible');
    await first.hover();
    await tooltip.getByText("单击定位原文", { exact: true }).waitFor();
    await tooltip.getByText("双击或 Shift+Enter 播放", { exact: true }).waitFor();
    assert.equal(await fillFor(first, "--clip-hover"), true, "speaker hover keeps the speaker tint");

    const failed = clip(4);
    await failed.hover();
    await tooltip.getByText("生成失败", { exact: true }).waitFor();
    await tooltip.getByText("单击定位原文", { exact: true }).waitFor();
    assert.equal(await tooltip.getByText("双击或 Shift+Enter 播放", { exact: true }).count(), 0);
    assert.equal(await fillFor(failed, "--clip-hover"), true, "failure hover stays red");
    await clip(3).hover();
    await tooltip.getByText("正在生成…", { exact: true }).waitFor();
    assert.equal(await tooltip.getByText("双击或 Shift+Enter 播放", { exact: true }).count(), 0);

    await first.click();
    await page.getByRole("tab", { name: "片段属性", exact: true }).click();
    const play = page.getByRole("button", { name: "从这里播放", exact: true });
    await play.waitFor();
    assert.equal(await play.isEnabled(), true);
    const playFill = await play.evaluate(el => {
      const style = getComputedStyle(el);
      return { actual: style.backgroundColor, primary: style.getPropertyValue("--primary").trim() };
    });
    assert.equal(playFill.actual, playFill.primary);
    assert.equal(await first.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await mkdir("src-tauri/target/workbench-acceptance/audio-track", { recursive: true });
    await page.mouse.move(8, 5);
    await page.screenshot({ path: `src-tauri/target/workbench-acceptance/audio-track/roles-${theme}-1024.png` });
    assert.equal(await fillFor(first, "--clip-selection"), true);
    assert.equal(await first.evaluate(el => getComputedStyle(el).boxShadow), "none");
    await page.keyboard.press("Tab");
    await first.focus();
    assert.equal(await first.evaluate(el => el.matches(":focus-visible")), true);
    assert.notEqual(await first.evaluate(el => getComputedStyle(el).boxShadow), "none");
    const bar = page.getByRole("region", { name: "章节播放控制" });
    const laterTime = bar.getByText("0:02 / 0:04", { exact: true });
    await play.click();
    await laterTime.waitFor();
    await bar.getByRole("slider", { name: "播放进度" }).press("Home");
    await bar.getByText("0:00 / 0:04", { exact: true }).waitFor();
    await speakers.first().press("Enter");
    await page.getByRole("button", { name: "播放此片段", exact: true }).click();
    await laterTime.waitFor();
    await page.keyboard.press("Escape");
    await first.press("Shift+Enter");
    await laterTime.waitFor();
    const pause = bar.getByRole("button", { name: "暂停", exact: true });
    await pause.waitFor();
    await second.click();
    await page.mouse.move(8, 5);
    assert.equal(await first.getAttribute("data-playback-state"), "playing");
    assert.equal(await first.getAttribute("aria-pressed"), "false");
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    assert.equal(await second.getAttribute("data-playback-state"), null);
    assert.equal(await fillFor(second, "--clip-selection"), true);
    const icon = first.locator('[data-slot="clip-playback-icon"]');
    const playingIcon = await icon.innerHTML();
    await tooltip.waitFor({ state: "hidden" });
    await page.screenshot({ path: `src-tauri/target/workbench-acceptance/audio-track/playing-and-selected-${theme}-1024.png` });

    await pause.click();
    await bar.getByRole("button", { name: "继续播放", exact: true }).waitFor();
    assert.equal(await first.getAttribute("data-playback-state"), "paused");
    assert.notEqual(await icon.innerHTML(), playingIcon);
    assert.equal(await second.getAttribute("aria-pressed"), "true");
    await page.mouse.move(8, 5);
    await page.screenshot({ path: `src-tauri/target/workbench-acceptance/audio-track/paused-and-selected-${theme}-1024.png` });
    await page.evaluate(() => {
      const { arrangement, run } = window.fixture.audio;
      arrangement.pauses[0].durationMs = 2000;
      arrangement.revision++;
      arrangement.stale = true;
      run.revision++;
    });
    await page.getByText("停顿已更新，重新播放后生效。", { exact: true }).waitFor();
    assert.equal(await rail.locator('[data-slot="chapter-track-ticks"] span').count(), 0);
    await first.press("Shift+Enter");
    await bar.getByText("0:03 / 0:05", { exact: true }).waitFor();
    await rail.locator('[data-slot="chapter-track-ticks"] span').first().waitFor();
  });
}
