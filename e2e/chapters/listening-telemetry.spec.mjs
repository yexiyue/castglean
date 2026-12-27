import { expect, test } from "@playwright/test";

test("only confirmed listening counts, once per chapter and without private identifiers", async ({
  page,
}) => {
  // Capture at the application boundary without initializing an analytics SDK.
  await page.route("**/src/lib/telemetry.ts*", async (route) => {
    if (route.request().url().includes("original")) return route.continue();
    await route.fulfill({
      contentType: "text/javascript",
      body: `export * from "/src/lib/telemetry.ts?original";
      export function sampleListeningTime(source, position) {
        if (source && position > 0) (window.samples ??= []).push(position);
      }
      export function captureAnalyticsEvent(name, fields) {
        (window.listeningCalls ??= []).push([name, fields]);
      }`,
    });
  });
  await page.goto("/__chapter-player");
  const events = await page.evaluate(async () => {
    const { mountPlayer } = await import(
      "/tests/helpers/chapter-player-fixture.tsx"
    );
    const player = mountPlayer();
    player.render({
      run: {
        projectId: "private-book",
        chapterId: "private-chapter",
        chapterTitle: "private title",
        id: "recording",
        mode: "narrator",
        status: "succeeded",
      },
      arrangement: {
        revision: 0,
        pauses: [{ afterIndex: 0, durationMs: 1500 }],
      },
      units: [0, 1].map((index) => ({
        index,
        status: "done",
        durationMs: 8000,
        mediaId: "clip-" + index,
      })),
    });
    await player.call("start", 0, true);
    player.event("ended");
    await player.resumeBookmark(0, 0);
    await player.call("toggle");
    await player.call("toggle");
    function tick(seconds) {
      player.event("loadedmetadata");
      player.latestMedia().currentTime = seconds;
      player.event("timeupdate");
    }
    tick(2);
    player.event("ended");
    await Promise.resolve();
    tick(1); // authored silence, not speech
    player.event("ended");
    await Promise.resolve();
    tick(3);
    player.event("ended");
    player.dispose();
    return { calls: window.listeningCalls, samples: window.samples };
  });
  const fields = { mode: "narrator", batch: false };
  expect(events.samples).toEqual([2, 3]);
  expect(events.calls).toEqual([
    ["listening_started", fields],
    ["listening_finished", fields],
  ]);
});

test("only confirmed chapter speech crosses the local attribution IPC", async ({
  page,
}) => {
  await page.route("**/src/lib/telemetry.ts*", async (route) => {
    if (route.request().url().includes("original")) return route.continue();
    await route.fulfill({
      contentType: "text/javascript",
      body: `export * from "/src/lib/telemetry.ts?original";
        export function currentCloneEpoch() { return window.testEpoch; }`,
    });
  });
  await page.goto("/__chapter-player");
  const events = await page.evaluate(async () => {
    const { mountPlayer } = await import(
      "/tests/helpers/chapter-player-fixture.tsx"
    );
    const player = mountPlayer();
    const spans = [];
    window.__TAURI_INTERNALS__.invoke = async (name, payload) => {
      if (name === "record_clone_listening") spans.push(payload.span);
    };
    window.testEpoch = 1;
    let clock = 10000;
    performance.now = () => clock;
    Date.now = () => 1800000000000 + clock;
    player.render({
      run: {
        projectId: "private-book",
        chapterId: "private-chapter",
        chapterTitle: "private title",
        id: "recording",
        mode: "narrator",
        status: "succeeded",
      },
      arrangement: {
        revision: 0,
        pauses: [{ afterIndex: 0, durationMs: 1500 }],
      },
      units: [0, 1].map((index) => ({
        index,
        status: "done",
        durationMs: 8000,
        mediaId: "clip-" + index,
      })),
    });
    function tick(seconds) {
      const audio = player.latestMedia();
      audio.playbackRate = 2;
      audio.volume = 1;
      clock += 250;
      audio.currentTime = seconds;
      player.event("timeupdate");
    }
    await player.call("start", 0, true);
    tick(0);
    tick(0.5);
    player.event("ended");
    await player.resumeBookmark(0, 0);
    player.event("loadedmetadata");
    tick(0);
    tick(0.5);
    tick(7);
    player.event("ended");
    await Promise.resolve();
    player.event("loadedmetadata");
    tick(0);
    tick(0.5);
    player.event("ended");
    await Promise.resolve();
    player.event("loadedmetadata");
    tick(0);
    tick(0.5);
    window.testEpoch = null;
    tick(1);
    tick(1.5);
    player.dispose();
    return spans;
  });
  expect(events).toHaveLength(2);
  expect(events[0].session).toBeTruthy();
  for (const [i, event] of events.entries()) {
    expect(event).toEqual({
      session: events[0].session,
      sequence: i + 1,
      runId: "recording",
      mediaId: "clip-" + i,
      unitIndex: i,
      startMs: 0,
      endMs: 500,
      elapsedMs: 250,
      endedAt: expect.any(Number),
      rate: 2,
    });
  }
});
