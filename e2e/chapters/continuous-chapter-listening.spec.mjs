import { expect, test } from "@playwright/test";

test("pausing while waiting for the first or next unit preserves the batch cursor", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    let ready = 0;
    const player = mountPlayer();
    const status = () => ({
      run: { id: "r", projectId: "p", chapterId: "c", chapterTitle: "C", status: "running" },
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
  expect(await page.evaluate(() => window.batchMedia.player.snapshot().src)).toMatch(/unit-1$/);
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
  expect(snapshot.src).toMatch(/unit-0$/);
});

for (const [locale, theme, width] of [["zh", "light", 1440], ["en", "dark", 1024]]) {
  test(`the listening popover opens above the toolbar without resizing the reader (${locale})`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 680 });
    await page.goto(`/project/fixture-project?fixture=desktop&analysis=1&audio=1&batchProgress=1&locale=${locale}&theme=${theme}`);
    const bar = page.locator('[data-slot="chapter-playback-bar"]');
    const trigger = bar.getByRole("button", { name: locale === "zh" ? "播放列表" : "Play queue" });
    const panel = page.locator('[data-slot="playback-queue-panel"]');
    const reader = page.locator('[data-slot="chapter-reader"]');
    await expect(trigger).toContainText("1/3");
    await expect(panel).toBeHidden();
    await trigger.focus();
    const before = await reader.boundingBox();
    const barBefore = await bar.boundingBox();
    await page.keyboard.press("Enter");
    await expect(panel).toBeVisible();
    await expect(trigger).not.toContainText("1/3");
    await expect(panel.getByRole("status")).toContainText("1/3");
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
