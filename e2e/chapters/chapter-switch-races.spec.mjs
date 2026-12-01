import { expect, test } from "@playwright/test";

async function setup(page, { gap = false, follow = false } = {}) {
  await page.goto("/");
  await page.evaluate(async ({ gap, follow }) => {
    const { mountPlayer } = await import("/tests/helpers/chapter-player-fixture.tsx");
    const { chapterPlaybackPlan } = await import("/tests/helpers/chapter-playback-plan.ts");
    const { commands } = await import("/src/lib/bindings.ts");
    const { pauseChapterPlayback } = await import("/src/lib/chapter-playback.ts");
    const chapters = ["A", "B", "C"].map(id => ({ id, title: id }));
    const recordings = new Map(chapters.map(({ id }) => [id, {
      run: {
        projectId: "book", chapterId: id, chapterTitle: id, id, mode: "narrator",
        status: gap && id === "A" ? "running" : "succeeded", adoption: "adopted",
      },
      units: [0, 1, 2].map(index => ({
        index, durationMs: 10000, range: { start: index, end: index + 1 },
        status: gap && id === "A" && index > 0 ? "pending" : "done",
        mediaId: gap && id === "A" && index > 0 ? null : id + index,
      })),
      arrangement: { pauses: [], revision: 3 },
    }]));
    const player = mountPlayer(false, { projectId: "book", chapters, chapterId: "A", mode: "narrator" });
    const h = window.switchTest = { player, pauseChapterPlayback, recordings };
    commands.listeningBatchStatus = async () => null;
    commands.chapterAudioStatus = async (_, id) => recordings.get(id);
    commands.chapterAudioPlayback = async (_, id, from, clip) => {
      if (id === "B") await h.beforePlan?.();
      return chapterPlaybackPlan(recordings.get(id), id, from, clip);
    };
    player.render(recordings.get("A"));
    if (follow) await player.resumeBookmark(0, 0);
    else await player.call("start", 0);
    h.original = player.latestMedia();
    player.event("loadedmetadata");
    h.original.currentTime = 3;
    player.event("timeupdate");
    const play = window.Audio.prototype.play;
    window.Audio.prototype.play = function () {
      const started = play.call(this);
      if (!this.src.endsWith("/B0")) return started;
      h.candidate = this;
      return h.beforePlay?.() ?? started;
    };
  }, { gap, follow });
}

const snapshot = page => page.evaluate(() => window.switchTest.player.snapshot());

test("a failed neighbor leaves the original media, position and queue target intact", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const h = window.switchTest;
    h.beforePlay = () => Promise.reject(new Error("unreadable neighbor"));
    return h.player.choose("B");
  });
  await expect.poll(() => page.evaluate(() => window.switchTest.player.choiceError())).toBe("B");
  expect(await snapshot(page)).toMatchObject({ active: true, playing: true, failed: false, time: 3, target: { chapterId: "A" } });
  expect(await page.evaluate(() => {
    const { original, candidate } = window.switchTest;
    return [original.paused, original.currentTime, candidate.paused, candidate.src];
  })).toEqual([false, 3, true, ""]);
});

test("natural unit changes during plan and media preparation preserve the choice", async ({ page }) => {
  await setup(page);
  await page.evaluate(() => {
    const h = window.switchTest;
    h.beforePlan = () => new Promise(resolve => { h.releasePlan = resolve; });
    h.beforePlay = () => {
      let muted = h.candidate.muted;
      Object.defineProperty(h.candidate, "muted", {
        get: () => muted,
        set(value) {
          if (!value && !h.original.paused) h.overlap = true;
          muted = value;
        },
      });
      return new Promise(resolve => { h.releaseMedia = resolve; });
    };
    h.pending = h.player.choose("B");
  });
  await page.waitForFunction(() => !!window.switchTest.releasePlan);
  await page.evaluate(() => {
    const h = window.switchTest;
    h.original.dispatchEvent(new Event("ended"));
    h.releasePlan();
  });
  await page.waitForFunction(() => !!window.switchTest.releaseMedia);
  expect(await snapshot(page)).toMatchObject({ unit: { index: 1 }, target: { chapterId: "A" } });
  expect(await page.evaluate(() => {
    const { original, candidate } = window.switchTest;
    return [original.paused, candidate.muted];
  })).toEqual([false, true]);
  await page.evaluate(async () => {
    const h = window.switchTest;
    h.original.dispatchEvent(new Event("ended"));
    h.releaseMedia();
    await h.pending;
    // Queued events from the retired element must never act on its successor.
    h.original.dispatchEvent(new Event("ended"));
    h.original.dispatchEvent(new Event("error"));
  });
  await expect.poll(() => snapshot(page)).toMatchObject({ playing: true, failed: false, unit: { index: 0 }, target: { chapterId: "B" } });
  expect(await page.evaluate(() => {
    const { original, candidate, overlap } = window.switchTest;
    return [original.paused, original.src, candidate.muted, candidate.paused, !!overlap];
  })).toEqual([true, "", false, false, false]);
});

test("stop also cancels a choice still waiting for the neighbor's status", async ({ page }) => {
  await setup(page);
  await page.evaluate(async () => {
    const h = window.switchTest;
    const { commands } = await import("/src/lib/bindings.ts");
    commands.chapterAudioStatus = () => new Promise(resolve => { h.releaseStatus = resolve; });
    const pending = h.player.choose("B");
    await h.player.call("stop");
    h.releaseStatus(h.recordings.get("B"));
    await pending;
  });
  expect(await snapshot(page)).toMatchObject({ active: false, failed: false });
  expect(await page.evaluate(() => {
    const h = window.switchTest;
    return [h.player.latestMedia() === h.original, h.player.choiceError()];
  })).toEqual([true, null]);
});

for (const action of ["external pause", "media pause", "stop", "choose C"]) {
  test(`${action} wins over a late neighbor play result`, async ({ page }) => {
    await setup(page);
    await page.evaluate(() => {
      const h = window.switchTest;
      h.beforePlay = () => new Promise(resolve => { h.release = resolve; });
      h.pending = h.player.choose("B");
    });
    await page.waitForFunction(() => !!window.switchTest.release);
    await page.evaluate(async action => {
      const h = window.switchTest;
      if (action === "external pause") h.pauseChapterPlayback();
      else if (action === "media pause") h.original.pause();
      else if (action === "stop") await h.player.call("stop");
      else await h.player.choose("C");
      h.release();
      await h.pending;
    }, action);
    const expected = action === "stop" ? null : action === "choose C" ? "C" : "A";
    await expect.poll(async () => (await snapshot(page)).target?.chapterId ?? null).toBe(expected);
    expect((await snapshot(page)).playing).toBe(action === "choose C");
    expect(await page.evaluate(() => {
      const h = window.switchTest;
      return [h.candidate.paused, h.candidate.src, h.player.choiceError()];
    })).toEqual([true, "", null]);
  });
}

for (const follow of [false, true]) {
  test(`failed neighbor plan preserves the ${follow ? "automatic buffer" : "manual gap"}`, async ({ page }) => {
    await setup(page, { gap: true, follow });
    await page.evaluate(() => window.switchTest.player.event("ended"));
    await expect.poll(() => snapshot(page)).toMatchObject({ active: false, gapIndex: 1, stoppedAfterIndex: 0 });
    const before = await snapshot(page);
    expect(typeof before.bufferIntent).toBe(follow ? "number" : "undefined");
    await page.evaluate(() => {
      const h = window.switchTest;
      h.beforePlan = () => { throw new Error("plan unavailable"); };
      return h.player.choose("B");
    });
    await expect.poll(() => page.evaluate(() => window.switchTest.player.choiceError())).toBe("B");
    expect(await snapshot(page)).toEqual(before);
    if (follow) {
      await page.evaluate(() => {
        const next = window.switchTest.recordings.get("A").units[1];
        Object.assign(next, { status: "done", mediaId: "A1" });
      });
      await expect.poll(() => snapshot(page)).toMatchObject({ playing: true, unit: { index: 1 }, target: { chapterId: "A" } });
    }
  });
}
