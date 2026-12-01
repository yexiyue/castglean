import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";

test("chapter-real-media", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
try {
 await page.goto("http://localhost:1437/");
 await page.evaluate(async () => {
   const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
   window.realPlayer = mountPlayer(true);
   window.realStatus = { run: { id: "real", projectId: "p", chapterId: "c1", chapterTitle: "Chapter 1" }, arrangement: { revision: 1, pauses: [{ afterIndex: 0, durationMs: 500 }] }, units: [0, 1].map((index) => ({ index, mediaId: `unit-${index}`, durationMs: 1200, status: "done", segmentId: `s-${index}` })) };
   window.realPlayer.render(window.realStatus);
   await window.realPlayer.call("start", 1);
 });
 await page.waitForFunction(() => window.realPlayer.snapshot().playing);
 const laterStart = await page.evaluate(() => window.realPlayer.snapshot());
 assert.equal(laterStart.unit.index, 1);
 assert.ok(laterStart.time >= 1.7, "real unit playback reports its chapter start including earlier silence");
 assert.ok(laterStart.currentTime < 1, "the media itself starts near the beginning of the selected unit");
 await page.evaluate(() => window.realPlayer.call("start", 0));
 await page.waitForFunction(() => window.realPlayer.snapshot().playing);
 const before = await page.evaluate(() => window.realPlayer.snapshot());
 await page.evaluate(() => window.realPlayer.render({ run: { id: "other", projectId: "p", chapterId: "c2", chapterTitle: "Chapter 2" }, arrangement: { revision: 0, pauses: [] }, units: [] }));
 await page.waitForFunction(previous => window.realPlayer.snapshot().currentTime > previous, before.currentTime);
 const during = await page.evaluate(() => window.realPlayer.snapshot());
 assert.equal(during.active, true);
 assert.equal(during.target.chapterId, "c1");
 assert.equal(during.src, before.src);
 assert.ok(during.currentTime > before.currentTime, "real media continues while another chapter is browsed");
 await page.evaluate(() => window.realPlayer.render(window.realStatus));
 await page.evaluate(() => window.realPlayer.call("seek", 1.4));
 await page.waitForFunction(() => window.realPlayer.snapshot().pauseAfter === 0 && window.realPlayer.snapshot().currentTime > 0);
 await page.evaluate(() => window.realPlayer.call("toggle"));
 const frozen = await page.evaluate(() => window.realPlayer.snapshot());
 assert.equal(frozen.paused, true); assert.equal(frozen.pauseAfter, 0);
 const other = await browser.newPage(); await other.goto("about:blank");
 await page.waitForTimeout(250);
 const later = await page.evaluate(() => window.realPlayer.snapshot());
 assert.ok(Math.abs(later.currentTime - frozen.currentTime) < 0.05, "paused silence does not drift while page is hidden");
 await other.close(); await page.bringToFront();
 await page.evaluate(() => window.realPlayer.call("toggle"));
 await page.waitForFunction(() => window.realPlayer.snapshot().unit?.index === 1 && window.realPlayer.snapshot().playing);
 const resumed = await page.evaluate(() => window.realPlayer.snapshot());
 assert.equal(resumed.duration, 2.9); assert.equal(resumed.failed, false);
 const disposed = await page.evaluate(() => window.realPlayer.dispose());
 assert.equal(disposed.paused, true);
 assert.equal(disposed.src, "");
 console.log("PASS real PCM audio and silence playback, seek within silence, pause/background/resume and next-unit transition");
} finally { await browser.close(); }
});

test("a corrupt adjacent WAV leaves the original recording playing until a valid replacement starts", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const { commands } = await import("/src/lib/bindings.ts");
    const chapters = ["one", "two"].map(id => ({ id, title: id }));
    const player = window.realPlayer = mountPlayer(true, { projectId: "book", chapters, chapterId: "one", mode: "narrator" });
    const recording = id => ({
      run: { id, projectId: "book", chapterId: id, chapterTitle: id, adoption: "adopted", status: "succeeded", mode: "narrator" },
      units: [{ index: 0, status: "done", durationMs: 1200, mediaId: id }],
    });
    commands.chapterAudioStatus = async (_, chapter) => recording(chapter);
    commands.chapterAudioPlayback = async (_, run) => chapterPlaybackPlan(recording(run), run, 0, false);
    const wav = window.__TAURI_INTERNALS__.convertFileSrc;
    window.__TAURI_INTERNALS__.convertFileSrc = id => id === "two" && !window.validWav
      ? "data:audio/wav;base64,YmFk"
      : wav(id);
    player.render(recording("one"));
    await player.call("start", 0);
    window.originalMedia = player.latestMedia();
    window.originalMedia.playbackRate = 0.25;
  });
  await page.waitForFunction(() => !window.originalMedia.paused && window.originalMedia.currentTime > 0);
  await page.evaluate(() => window.realPlayer.choose("two"));
  await page.waitForFunction(() => window.realPlayer.choiceError() === "two");
  assert.deepEqual(await page.evaluate(() => [
    window.realPlayer.snapshot().target.chapterId, window.originalMedia.paused, window.realPlayer.snapshot().failed,
  ]), ["one", false, false]);
  await page.evaluate(() => { window.validWav = true; return window.realPlayer.choose("two"); });
  await page.waitForFunction(() => window.realPlayer.snapshot().target?.chapterId === "two");
  assert.equal(await page.evaluate(() => window.originalMedia.paused && !window.realPlayer.latestMedia().paused), true);
  await page.evaluate(() => window.realPlayer.dispose());
});
