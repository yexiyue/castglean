import { expect, test } from "@playwright/test";

test("pausing while waiting for the first or next unit preserves the batch cursor", async ({ page }) => {
  await page.goto("/__chapter-player");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    window.isTauri = true;
    let ready = 0;
    const player = mountPlayer();
    const status = () => ({
      run: { id: "r", projectId: "p", chapterId: "c", chapterTitle: "C", mode:"narrator",status: "running",revision: ready },
      arrangement: {revision:0,pauses:[]},
      units: [0, 1].map(index => ({
        index,
        status: index < ready ? "done" : "pending",
        mediaId: index < ready ? "unit-" + index : null,
        durationMs: index < ready ? 1500 : null,
      })),
    });
    commands.listeningBatchStatus = async () => ({
      id: "batch", projectId: "p", mode: "narrator", status: "running",
      chapters: [{ chapterId: "c", stage: "generating", runId: "r" }],
    });
    commands.chapterAudioStatus = async () => status();
    window.batchMedia = {
      player,
      publish(n) { ready = n; player.render(status()); },
    };
    window.batchMedia.publish(0);
    player.follow();
    player.pauseBatch();
    window.batchMedia.publish(1);
  });
  const calls = () => page.evaluate(() => window.batchMedia.player.snapshot().playCalls ?? 0);
  await page.waitForTimeout(850);
  expect(await calls()).toBe(0);
  await page.evaluate(() => window.batchMedia.player.resumeBatch());
  await expect.poll(calls).toBe(1);
  await page.evaluate(() => {
    const { player, publish } = window.batchMedia;
    player.event("ended");
    player.pauseBatch();
    publish(2);
  });
  await page.waitForTimeout(950);
  expect(await calls()).toBe(1);
  await page.evaluate(() => window.batchMedia.player.resumeBatch());
  await expect.poll(calls).toBe(2);
  expect(await page.evaluate(() => new URL(window.batchMedia.player.snapshot().src).pathname)).toBe("/unit-1");
});

test("a newer audio choice releases a pending first-clip read without taking playback back", async ({ page }) => {
  await page.goto("/__chapter-player");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    const { pauseChapterPlayback } = await import("/src/lib/chapter-playback.ts");
    window.isTauri = true;
    const player = mountPlayer();
    commands.listeningBatchStatus = async () => ({
      id: "batch", projectId: "p", mode: "narrator", status: "running",
      chapters: [{chapterId: "c", stage: "generating", runId: "r"}],
    });
    commands.chapterAudioStatus = () => new Promise(resolve => {
      window.finishClipRead = () => {
        pauseChapterPlayback();
        resolve({
          run: {id:"r",projectId:"p",chapterId:"c",mode:"narrator",status:"running"},
          units: [{index:0,status:"done",mediaId:"old",durationMs:1200}],
        });
      };
    });
    window.batchProbe = player;
    player.render(null);
    player.follow();
  });
  await page.waitForFunction(() => !!window.finishClipRead);
  await page.evaluate(() => window.finishClipRead());
  await expect.poll(() => page.evaluate(() => window.batchProbe.batchCursor())).toBeNull();
  expect(await page.evaluate(() => window.batchProbe.snapshot().playCalls ?? 0)).toBe(0);
});

test("pausing the current recording wins over a late playback plan", async ({ page }) => {
  await page.goto("/");
  const snapshot = await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    const player = mountPlayer();
    player.render({
      run: { id: "run", projectId: "book", chapterId: "c", chapterTitle: "C", status: "succeeded" },
      units: [0, 1].map(index => ({ index, status: "done", mediaId: "unit-" + index, durationMs: 2000 })),
    });
    await player.call("start", 0);
    let release;
    const prepared = commands.chapterAudioPlayback;
    commands.chapterAudioPlayback = async (...args) => {
      await new Promise(resolve => { release = resolve; });
      return prepared(...args);
    };
    const pending = player.call("start", 1);
    await player.call("toggle");
    release();
    await pending;
    return player.snapshot();
  });
  expect(snapshot.paused).toBe(true);
  expect(snapshot.playCalls).toBe(1);
  expect(new URL(snapshot.src).pathname).toBe("/unit-0");
});

for (const [locale, theme, width] of [["zh", "light", 1440], ["en", "dark", 1024]]) {
  test(`the listening popover opens above the toolbar without resizing the reader (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 680 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&audio=1&batchProgress=1&locale=${locale}&theme=${theme}`);
    const bar = page.locator('[data-slot="chapter-playback-bar"]');
    const zh = locale === "zh";
    const trigger = bar.getByRole("button", { name: zh ? "连播队列" : "Play queue" });
    // 就绪章数是左区的只读状态；浮层打开期间只在浮层里显示一次。
    const ready = bar.getByText(zh ? "已就绪 1/3 章" : "1/3 chapters ready", { exact: true });
    const panel = page.locator('[data-slot="playback-queue-panel"]');
    const reader = page.locator('[data-slot="chapter-reader"]');
    await expect(ready).toBeVisible();
    await expect(trigger).toHaveText("");
    await expect(panel).toBeHidden();
    await trigger.focus();
    const before = await reader.boundingBox();
    const barBefore = await bar.boundingBox();
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await expect(ready).toBeHidden();
    await expect(panel.getByRole("status")).toContainText("1/3");
    const ring = panel.locator('[data-slot="circular-progress"]');
    await expect(ring).toHaveAttribute("aria-valuenow", "1");
    await expect(ring).toHaveAttribute("aria-valuemax", "3");
    await expect(ring).toHaveAttribute("aria-hidden", "true");
    const stop = panel.getByRole("button", {name: zh ? "停止生成" : "Stop generating"});
    const center = async element => element.evaluate(node => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    });
    await expect.poll(async () => Math.abs(await center(ring) - await center(stop))).toBeLessThan(2);
    expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(panel.getByRole("list")).toHaveCount(1);
    await expect(panel.getByRole("combobox")).toHaveCount(0);
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await expect(panel.getByRole("listitem").nth(1)).toContainText(locale === "zh" ? "正在生成音频" : "Generating audio");
    await expect.poll(async () => {
      const popup = await panel.boundingBox();
      return popup.y + popup.height <= (await trigger.boundingBox()).y + 1;
    }).toBe(true);
    expect(await reader.boundingBox()).toEqual(before);
    expect(await bar.boundingBox()).toEqual(barBefore);
    await expect.poll(() => panel.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0.99);
    await page.screenshot({ path: testInfo.outputPath("listening-popover.png") });
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await expect(panel).toBeVisible();
    await reader.click({ position: { x: 30, y: 30 } });
    await expect(panel).toBeHidden();
  });
}

test("transport follows the listening chapter and scrubs only on release", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1240, height: 820 });
  await page.addInitScript(() => {
    window.Audio = class extends EventTarget {
      paused = true; currentTime = 0; src = "";
      constructor() { super(); window.testMedia = this; }
      load() {
        this.paused = true; this.currentTime = 0;
        queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata")));
      }
      play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute() {}
    };
  });
  await page.goto("/project/fixture-project?fixture=desktop&audio=1&analysis=1");
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  const previous = bar.getByRole("button", { name: "播放上一章" });
  const next = bar.getByRole("button", { name: "播放下一章" });
  const queue = bar.locator('[data-action="playback-queue"]');
  // 章名是左区的只读状态，随播放会话更新；入口是右侧的图标按钮。
  const nowPlaying = bar.getByText(/^第\d章 山雨$/);
  const seek = bar.getByRole("slider", { name: "播放进度" });
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const book = await commands.localProjectSnapshot("fixture-project");
    const recordings = new Map(book.chapters.map((c, i) => [c.id, {
      run: { id: "run-" + c.id, projectId: book.id, chapterId: c.id, chapterTitle: c.title, mode: "narrator", adoption: "adopted", status: "succeeded" },
      units: [0, 1].map(index => ({ index, status: "done", mediaId: "media-" + i + "-" + index, durationMs: 30000, range: { start: 0, end: 2 } })),
      arrangement: { pauses: [], revision: 0 },
    }]));
    const original = commands.chapterAudioStatus;
    commands.chapterAudioStatus = (project, chapter, mode, run, complete) => {
      if (chapter === book.chapters[2].id && !window.lastReady) return Promise.resolve(null);
      if (run || complete) return Promise.resolve(recordings.get(chapter));
      return original(project, chapter, mode, run, complete);
    };
    commands.chapterAudioPlayback = async (_, run, from, clip) =>
      chapterPlaybackPlan(recordings.get(run.slice(4)), run, from, clip);
  });
  const reader = page.locator("main[data-chapter-id]");
  const reading = await reader.getAttribute("data-chapter-id");
  await next.click();
  await expect(nowPlaying).toContainText("第2章");
  await expect(previous).toBeEnabled();
  await bar.getByRole("button", { name: "暂停", exact: true }).click();
  const track = bar.locator('[data-slot="slider-control"]');
  const bounds = await track.boundingBox();
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(bounds.x + bounds.width / 4, y);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.75, y, { steps: 8 });
  expect(await page.evaluate(() => new URL(window.testMedia.src).pathname)).toBe("/media-1-0");
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => new URL(window.testMedia.src).pathname)).toBe("/media-1-1");
  expect(await page.evaluate(() => window.testMedia.paused)).toBe(true);
  await expect(seek).toHaveAttribute("aria-valuetext", /0:4[45] \/ 1:00/);
  await page.screenshot({ path: testInfo.outputPath("chapter-seek-hover.png"), animations: "disabled" });
  await seek.press("Home");
  await expect(seek).toHaveAttribute("aria-valuetext", "0:00 / 1:00");
  await seek.press("End");
  await expect(seek).toHaveAttribute("aria-valuetext", "1:00 / 1:00");
  const layout = () => Promise.all([bar.boundingBox(), reader.boundingBox(), next.boundingBox()]);
  const beforeFailure = await layout();
  await next.focus();
  await next.press("Enter");
  const panel = page.locator('[data-slot="playback-queue-panel"]');
  await expect(bar.getByText("所选章节还没有可播放的音频", { exact: true })).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(next).toBeFocused();
  await expect.poll(layout).toEqual(beforeFailure);
  await expect(nowPlaying).toContainText("第2章");
  const dir = page.locator('[data-slot="chapter-directory-scroll"]');
  await expect(dir.locator('[data-slot="chapter-directory-row"][data-playing="true"]')).toContainText("第2章");
  const ch3Play = dir.locator('button[data-action="directory-play-chapter"]').nth(2);
  await ch3Play.click({ force: true });
  await expect.poll(() => page.evaluate(() => window.fixture.singleBatch?.chapters[0].chapterId)).toBe("chapter-2");
  await expect(bar.getByText("所选章节还没有可播放的音频", { exact: true })).toHaveCount(0);
  await expect(nowPlaying).toContainText("第2章");
  await expect(reader).toHaveAttribute("data-chapter-id", reading);
  await page.evaluate(() => { window.lastReady = true; });
  await next.click();
  await expect(nowPlaying).toContainText("第3章");
  await expect(next).toBeDisabled();
  await previous.click();
  await expect(nowPlaying).toContainText("第2章");
  await expect(reader).toHaveAttribute("data-chapter-id", reading);
  await queue.click();
  await expect(panel.getByRole("listitem")).toHaveCount(1);
  await expect(panel.getByRole("listitem")).toContainText("第3章");
  await page.keyboard.press("Escape");
});

test("a finished single chapter only reports completion in its own row", async ({ page }) => {
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&holdListening=1&groupSpeech=1");
  const bar = page.locator('[data-slot="chapter-playback-bar"]');
  await bar.getByRole("button", {name:"本书音频设置"}).click();
  const settings = page.getByRole("dialog", { name: "本书音频设置" });
  await settings.getByRole("radio", {name:"多角色",exact:true}).check();
  await settings.getByRole("button", {name:"自动配音并播放"}).click();
  await expect.poll(() => page.evaluate(() => Boolean(window.fixture.singleBatch?.id))).toBe(true);
  if (await settings.isVisible()) await page.keyboard.press("Escape");
  await bar.getByRole("button", {name:"连播队列"}).click();
  const panel = page.locator('[data-slot="playback-queue-panel"]');
  await expect(panel.getByRole("status")).toContainText("0/1");
  await page.evaluate(() => window.fixture.checkpointListening("completed"));
  await expect(panel.getByRole("list")).toHaveCount(0);
  await expect(panel).not.toContainText("1/1");
  await expect(panel.getByRole("button", {name:"生成并连播"})).toBeEnabled();
  await expect(panel.getByRole("button", {name:"停止生成"})).toHaveCount(0);
});

test("left directory plays chapters independently, shows batch dots, and cross-page bar hides queue without a batch", async ({ page }) => {
  await page.setViewportSize({ width: 1240, height: 760 });
  await page.addInitScript(() => {
    window.Audio = class extends EventTarget {
      paused = true; currentTime = 0; src = "";
      load() {
        this.paused = true; this.currentTime = 0;
        queueMicrotask(() => this.dispatchEvent(new Event("loadedmetadata")));
      }
      play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
      pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
      removeAttribute() {}
    };
  });

  // 1. 有活跃批次时：左侧目录对未就绪章显示轻量状态点，离开工作台后跨页播放栏保留连播队列与返回原书。
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1&batchProgress=1");
  const dir = page.locator('[data-slot="chapter-directory-scroll"]');
  await expect(dir.locator('[data-slot="chapter-batch-dot"]')).toHaveCount(2);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const book = await commands.localProjectSnapshot("fixture-project");
    const recording = {
      run: { id: "run-ch0", projectId: book.id, chapterId: book.chapters[0].id, chapterTitle: book.chapters[0].title, mode: "narrator", adoption: "adopted", status: "succeeded" },
      units: [{ index: 0, status: "done", mediaId: "media-0-0", durationMs: 30000, range: { start: 0, end: 2 } }],
      arrangement: { pauses: [], revision: 0 },
    };
    const original = commands.chapterAudioStatus;
    commands.chapterAudioStatus = (project, chapter, mode, run, complete) =>
      chapter === book.chapters[0].id && (run || complete)
        ? Promise.resolve(recording)
        : original(project, chapter, mode, run, complete);
    commands.chapterAudioPlayback = async (_, run, from, clip) =>
      chapterPlaybackPlan(recording, run, from, clip);
  });
  await dir.locator('button[data-action="directory-play-chapter"]').first().click({ force: true });
  await expect(page.locator('[data-slot="chapter-playback-bar"]').getByRole("button", { name: "暂停", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "工程首页", exact: true }).click();
  // The workspace and global players use the same controls during navigation.
  await expect(page.getByRole("navigation", { name: "应用导航" })).toBeVisible();
  const globalBar = page.locator('[data-slot="chapter-playback-bar"]');
  await expect(globalBar).toBeVisible();
  const globalQueue = globalBar.locator('[data-action="playback-queue"]');
  await expect(globalQueue).toBeVisible();
  await globalQueue.click();
  const panel = page.locator('[data-slot="playback-queue-panel"]');
  await expect(panel.getByRole("listitem")).toHaveCount(3);
  await expect(panel.getByRole("button", { name: "返回原书" })).toBeVisible();
  await page.keyboard.press("Escape");

  // 2. 无批次时：左侧目录可独立切播且不移动正文，离开工作台后跨页播放栏隐藏连播队列图标。
  await page.goto("/project/fixture-project?fixture=desktop&analysis=1&audio=1");
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const book = await commands.localProjectSnapshot("fixture-project");
    const recordings = new Map(book.chapters.map((c, i) => [c.id, {
      run: { id: "run-" + c.id, projectId: book.id, chapterId: c.id, chapterTitle: c.title, mode: "narrator", adoption: "adopted", status: "succeeded" },
      units: [0].map(index => ({ index, status: "done", mediaId: "media-" + i + "-" + index, durationMs: 30000, range: { start: 0, end: 2 } })),
      arrangement: { pauses: [], revision: 0 },
    }]));
    const original = commands.chapterAudioStatus;
    commands.chapterAudioStatus = (project, chapter, mode, run, complete) => {
      if (run || complete) return Promise.resolve(recordings.get(chapter));
      return original(project, chapter, mode, run, complete);
    };
    commands.chapterAudioPlayback = async (_, run, from, clip) =>
      chapterPlaybackPlan(recordings.get(run.slice(4)), run, from, clip);
  });
  const reader = page.locator("main[data-chapter-id]");
  const initialChapter = await reader.getAttribute("data-chapter-id");
  await dir.locator('button[data-action="directory-play-chapter"]').nth(1).click({ force: true });
  await expect(dir.locator('[data-slot="chapter-directory-row"][data-playing="true"]')).toContainText("第2章");
  await expect(reader).toHaveAttribute("data-chapter-id", initialChapter);
  await page.getByRole("link", { name: "工程首页", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "应用导航" })).toBeVisible();
  await expect(globalBar).toBeVisible();
  await expect(globalBar.locator('[data-action="playback-queue"]')).toHaveCount(0);
});
