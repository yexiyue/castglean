import assert from "node:assert/strict";
import { test } from "../managed-browser.mjs";
import { expect } from "@playwright/test";

test("chapter-player", async ({ flowBrowser: browser }) => {
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto("http://localhost:1437/");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    window.player = mountPlayer();
    window.statusFixture = (count, file = null, run = "run", chapter = "chapter-1") => ({
      run: { id: run, projectId: "project-1", chapterId: chapter, chapterTitle: chapter, finalMediaId: file, finalDurationMs: file ? count * 10000 : null },
      units: Array.from({ length: count }, (_, index) => ({ index, status: "done", durationMs: 10000, mediaId: `unit-${index}`, segmentId: `segment-${index}` })),
    });
    window.player.render(window.statusFixture(3));
  });
  const call = (method, value, clipOnly = false) => page.evaluate(([method, value, clipOnly]) => window.player.call(method, value, clipOnly), [method, value, clipOnly]);
  const event = (type) => page.evaluate((type) => window.player.event(type), type);
  const snapshot = () => page.evaluate(() => window.player.snapshot());
  await call("start", 1);
  assert.equal((await snapshot()).duration, 30, "the clock covers the chapter through the playable end");
  assert.equal((await snapshot()).time, 10);
  assert.match((await snapshot()).src, /unit-1$/, "starts with the requested unit, not its predecessors");
  await event("loadedmetadata");
  await call("seek", 22);
  assert.equal((await snapshot()).paused, false, "cross-unit seek preserves playing intent");
  await event("loadedmetadata");
  assert.equal((await snapshot()).currentTime, 2);
  await call("toggle");
  await call("seek", 30);
  assert.equal((await snapshot()).currentTime, 10, "endpoint seek moves the actual final media");
  assert.equal((await snapshot()).paused, true, "paused seeking stays paused");
  await call("seek", 11);
  await event("loadedmetadata");
  assert.equal((await snapshot()).currentTime, 1);
  assert.equal((await snapshot()).paused, true);
  await page.evaluate(() => { const changed = window.statusFixture(4); changed.arrangement = { revision: 2, pauses: [{ afterIndex: 1, durationMs: 500 }] }; window.player.render(changed); });
  assert.equal((await snapshot()).duration, 30, "generation and arrangement changes do not alter a frozen queue");
  await page.evaluate(() => window.player.render(null));
  assert.equal((await snapshot()).active, true, "an empty browsing snapshot does not stop playback");
  await page.evaluate(() => window.player.render(window.statusFixture(2, null, "other-chapter-run", "chapter-2")));
  assert.equal((await snapshot()).active, true, "another chapter's run cannot replace the playing session");
  assert.equal((await snapshot()).target.chapterId, "chapter-1");
  await page.evaluate(() => window.player.render(window.statusFixture(4)));
  await call("toggle");
  await event("ended");
  assert.equal((await snapshot()).unit.index, 2);
  await event("ended");
  assert.equal((await snapshot()).active, false, "newly produced unit is not enqueued");
  assert.equal((await snapshot()).src, "", "stop detaches media");
  await page.evaluate(() => window.player.render(window.statusFixture(3, "chapter")));
  await call("start", 2);
  await event("loadedmetadata");
  assert.equal((await snapshot()).duration, 30);
  assert.equal((await snapshot()).time, 20);
  assert.equal((await snapshot()).currentTime, 0, "frozen composition begins at selected unit");
  await page.evaluate(() => window.player.render(window.statusFixture(3, "chapter", "other-run")));
  assert.equal((await snapshot()).active, false, "switching run stops playback");
  await page.evaluate(() => {
    const fixture = window.statusFixture(3);
    fixture.units[1].mediaId = null;
    window.player.render(fixture);
  });
  await call("start", 0);
  assert.equal((await snapshot()).duration, 10, "queue stops before a missing unit");
  await event("ended");
  assert.equal((await snapshot()).gapIndex, 1, "the unavailable segment remains visible after stopping");
  assert.equal((await snapshot()).target.chapterId, "chapter-1");
  await call("start", 2);
  assert.equal((await snapshot()).clock, "range");
  assert.equal((await snapshot()).time, 0);
  assert.equal((await snapshot()).duration, 10);
  assert.match((await snapshot()).src, /unit-2$/);
  await page.evaluate(() => {
    const fixture = window.statusFixture(3);
    fixture.arrangement = { revision: 1, pauses: [{ afterIndex: 0, durationMs: 500 }] };
    window.player.render(fixture);
  });
  await call("start", 1, true);
  assert.equal((await snapshot()).clock, "clip");
  assert.equal((await snapshot()).time, 0);
  assert.equal((await snapshot()).duration, 10);
  assert.match((await snapshot()).src, /unit-1$/);
  await call("start", 1);
  assert.equal((await snapshot()).time, 10.5);
  assert.equal((await snapshot()).duration, 30.5);
  await call("seek", 10.2);
  await event("loadedmetadata");
  assert.equal((await snapshot()).pauseAfter, 0);
  assert.ok(Math.abs((await snapshot()).currentTime - 0.2) < 0.00001);
  const bookmark = await snapshot();
  assert.equal(bookmark.offsetMs, 10200);
  await call("stop");
  await page.evaluate(({ unit, offsetMs }) => window.player.resumeBookmark(unit.index, offsetMs), bookmark);
  await event("loadedmetadata");
  assert.equal((await snapshot()).pauseAfter, 0);
  assert.ok(Math.abs((await snapshot()).currentTime - 0.2) < 0.00001);
  await call("toggle");
  assert.equal((await snapshot()).paused, true, "silence uses media clock and is pausable");
  await event("error");
  assert.equal((await snapshot()).active, false, "a media error releases the playing session");
  assert.equal((await snapshot()).failed, true);
  await page.evaluate(() => window.player.render(window.statusFixture(2, null, "another-run", "chapter-2")));
  await call("retry");
  await event("loadedmetadata");
  assert.equal((await snapshot()).target.chapterId, "chapter-1");
  assert.equal((await snapshot()).pauseAfter, 0);
  assert.ok(Math.abs((await snapshot()).currentTime - 0.2) < 0.00001);
  assert.equal((await snapshot()).failed, false);
  await event("error");
  await call("stop");
  await call("retry");
  assert.equal((await snapshot()).active, false);
  await page.evaluate(async () => {
    const { commands } = await import("/src/lib/bindings.ts");
    const prepare = commands.chapterAudioPlayback;
    window.player.render(window.statusFixture(2, null, "failed-plan", "original-chapter"));
    const plan = await prepare("project-1", "failed-plan", 1, true);
    window.planAttempts = [];
    commands.chapterAudioPlayback = async (...args) => {
      window.planAttempts.push(args);
      if (window.planAttempts.length === 1) throw new Error("plan unavailable");
      commands.chapterAudioPlayback = prepare;
      return plan;
    };
  });
  await call("start", 1, true);
  await expect.poll(async () => (await snapshot()).failed).toBe(true);
  await page.evaluate(() => window.player.render(window.statusFixture(2, null, "browse-run", "browsed-chapter")));
  await call("retry");
  await expect.poll(async () => (await snapshot()).active).toBe(true);
  assert.equal((await snapshot()).target.chapterId, "original-chapter");
  assert.equal((await snapshot()).unit.index, 1);
  assert.equal((await snapshot()).clock, "clip");
  assert.deepEqual(await page.evaluate(() => window.planAttempts), Array(2).fill(["project-1", "failed-plan", 1, true]));
  await page.evaluate(() => {
    const originalPlay = window.Audio.prototype.play;
    window.Audio.prototype.play = function () {
      originalPlay.call(this);
      window.Audio.prototype.play = originalPlay;
      return new Promise((_, reject) => { window.cancelPendingPlay = reject; });
    };
  });
  await call("start", 0);
  await call("toggle");
  await page.evaluate(() => window.cancelPendingPlay(new DOMException("Paused", "AbortError")));
  assert.equal((await snapshot()).active, true);
  assert.equal((await snapshot()).paused, true);
  assert.equal((await snapshot()).failed, false);
  const disposed = await page.evaluate(() => window.player.dispose());
  assert.equal(disposed.paused, true, "unmount pauses media");
  assert.equal(disposed.src, "", "unmount detaches the media source");
  assert.deepEqual(errors, []);
  console.log("PASS: player session boundaries, cross-file seeks, endpoint seeks, frozen queues, chapter offsets and cleanup");
} finally {
  await browser.close();
}
});

test("a buffered chapter resumes its own run when browsing changes during preparation", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { commands } = await import("/src/lib/bindings.ts");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const player = window.bufferedPlayer = mountPlayer();
    const status = {
      run: { id: "original", projectId: "book", chapterId: "one", status: "running" },
      units: [0, 1].map(index => ({ index, status: "done", mediaId: "unit-" + index, durationMs: 1000 })),
    };
    const partial = { ...status, units: [status.units[0], { ...status.units[1], status: "queued", mediaId: null }] };
    player.render(partial);
    await player.resumeBookmark(0, 0);
    commands.chapterAudioStatus = async () => status;
    commands.chapterAudioPlayback = async (_, runId, from) => {
      await new Promise(resolve => { window.finishBufferedRead = resolve; });
      return chapterPlaybackPlan(status, runId, from, false);
    };
    player.event("ended");
  });
  await expect.poll(() => page.evaluate(() => typeof window.finishBufferedRead)).toBe("function");
  await page.evaluate(() => {
    window.bufferedPlayer.render({ run: { id: "other", chapterId: "two", projectId: "book" }, units: [] });
    window.finishBufferedRead();
  });
  await expect.poll(() => page.evaluate(() => window.bufferedPlayer.snapshot().src)).toMatch(/unit-1$/);
  expect(await page.evaluate(() => window.bufferedPlayer.snapshot().target.chapterId)).toBe("one");
  await page.evaluate(() => window.bufferedPlayer.dispose());
});
