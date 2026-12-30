import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportFrontendFault } from "@/lib/frontend-log";
import { chapterPlaybackPlan } from "../../tests/helpers/chapter-playback-plan";
import type {
  commands,
  ChapterAudioStatusView_Serialize as Status,
} from "../lib/bindings";
import { desktopPostHogConfig } from "../lib/posthog-config";
import {
  _resetTelemetryRuntimeForTest,
  syncTelemetryState,
} from "../lib/telemetry";
import { useChapterPlayer } from "./use-chapter-player";

const host = vi.hoisted(() => ({
  chapterAudioPlayback: vi.fn<typeof commands.chapterAudioPlayback>(),
  recordCloneListening: vi.fn<typeof commands.recordCloneListening>(),
}));
const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  capture: vi.fn(),
}));
vi.mock("../lib/bindings", () => ({ commands: host }));
vi.mock("@/lib/frontend-log", () => ({ reportFrontendFault: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (id: string) => `local://${id}`,
  isTauri: () => false,
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: sdk }));
vi.mock("../lib/posthog-config", () => ({
  desktopPostHogConfig: vi.fn(() => ({
    apiKey: "fixture",
    apiHost: "https://invalid.test",
  })),
}));

const origin = 1_800_000_000_000;
let now: number;
let audio: TestAudio;
const play = vi.fn<() => Promise<void>>();
class TestAudio extends EventTarget {
  src = "";
  muted = false;
  paused = true;
  ended = false;
  seeking = false;
  volume = 1;
  playbackRate = 1;
  currentTime = 0;
  constructor() {
    super();
    audio = this;
  }
  emit(type: string) {
    this.dispatchEvent(new Event(type));
  }
  removeAttribute() {
    this.src = "";
  }
  load() {
    this.currentTime = 0;
    this.paused = true;
    this.ended = false;
    if (this.src) this.emit("loadedmetadata");
  }
  play() {
    this.paused = false;
    this.emit("play");
    return play();
  }
  pause() {
    this.paused = true;
    this.emit("pause");
  }
  tick(ms: number, position: number, event = "timeupdate") {
    now += ms;
    this.currentTime = position / 1000;
    this.emit(event);
  }
}

function chapter(id = "a") {
  return {
    run: {
      projectId: "private-book",
      chapterId: id,
      chapterTitle: "private title",
      id,
      mode: "narrator",
      revision: 1,
    },
    arrangement: { revision: 1, pauses: [{ afterIndex: 0, durationMs: 300 }] },
    units: [120, 20000].map((durationMs, index) => ({
      index,
      status: "done",
      mediaId: `${id}-${index}`,
      durationMs,
    })),
  } as Status;
}

// Render just the hook. Its transport callbacks read live refs, so the tests
// can drive the actual event listeners without a DOM, server or real audio.
let player: ReturnType<typeof useChapterPlayer>;
function Harness() {
  player = useChapterPlayer(chapter());
  return null;
}

function consent(analyticsEnabled: boolean, disabled = false) {
  syncTelemetryState(
    {
      analyticsEnabled,
      errorReportingEnabled: true,
      prompted: true,
      internalInstall: false,
      installId: "device",
    },
    disabled,
  );
}

const spans = () => host.recordCloneListening.mock.calls.map(([span]) => span);
const single = { continueBook: true };

beforeEach(() => {
  vi.clearAllMocks();
  _resetTelemetryRuntimeForTest();
  now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Date, "now").mockImplementation(() => origin + now);
  vi.stubGlobal("Audio", TestAudio);
  vi.stubGlobal("navigator", { onLine: true });
  host.chapterAudioPlayback.mockImplementation(async (_, run, index, clip) =>
    chapterPlaybackPlan(chapter(run), run, index, clip),
  );
  host.recordCloneListening.mockResolvedValue(undefined);
  play.mockResolvedValue(undefined);
  consent(true);
  renderToStaticMarkup(createElement(Harness));
});

afterEach(() => {
  player.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  _resetTelemetryRuntimeForTest();
});

describe("chapter playback diagnostics", () => {
  it("reports an active media error once even if play rejects too", async () => {
    const error = new Error("decode");
    play.mockImplementationOnce(async () => {
      Object.assign(audio, { error });
      audio.emit("error");
      throw new Error("play rejected");
    });
    await player.start(1, undefined, single);
    expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
      "playback_error",
      error,
    );
  });

  it("distinguishes plan IPC, gestures and cancelled choices from broken media", async () => {
    host.chapterAudioPlayback.mockRejectedValueOnce(new Error("ipc"));
    await player.start(1, undefined, single);
    play.mockRejectedValueOnce(new DOMException("", "NotAllowedError"));
    await player.start(1, undefined, single);
    const choice = player.beginChapterChoice();
    play.mockImplementationOnce(async () => {
      choice.abort();
      throw new Error("retired");
    });
    await player.start(1, undefined, {
      choice: choice.signal,
      allowed: () => true,
    });
    expect(reportFrontendFault).not.toHaveBeenCalled();
    const failure = new Error("play");
    play.mockRejectedValueOnce(failure);
    await player.start(1, undefined, {
      choice: player.beginChapterChoice().signal,
      allowed: () => true,
    });
    expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
      "playback_error",
      failure,
    );
  });
});

describe("local chapter listening evidence", () => {
  it("counts short units and the final tail once, with unit-local positions and no silence", async () => {
    await player.start(0, undefined, single);
    audio.ended = true;
    audio.paused = true;
    audio.tick(120, 120);
    audio.emit("pause");
    audio.emit("ended");
    await Promise.resolve();
    audio.tick(150, 150);
    audio.tick(150, 300, "ended");
    await Promise.resolve();
    audio.tick(250, 250);
    audio.emit("timeupdate");
    audio.tick(70, 320, "ended");
    audio.emit("ended");
    const session = spans()[0].session;
    expect(session).toMatch(/^[0-9a-f-]{36}$/);
    const common = { session, runId: "a", rate: 1 };
    expect(spans()).toEqual([
      {
        ...common,
        sequence: 1,
        mediaId: "a-0",
        unitIndex: 0,
        startMs: 0,
        endMs: 120,
        elapsedMs: 120,
        endedAt: origin + 120,
      },
      {
        ...common,
        sequence: 2,
        mediaId: "a-1",
        unitIndex: 1,
        startMs: 0,
        endMs: 250,
        elapsedMs: 250,
        endedAt: origin + 670,
      },
      {
        ...common,
        sequence: 3,
        mediaId: "a-1",
        unitIndex: 1,
        startMs: 250,
        endMs: 320,
        elapsedMs: 70,
        endedAt: origin + 740,
      },
    ]);
    const fields = { mode: "narrator", batch: false, source: "web_frontend" };
    expect(sdk.capture.mock.calls).toEqual([
      ["listening_started", fields],
      ["listening_finished", fields],
    ]);
  });

  it.each(["assistant", "version"] as const)(
    "measures %s chapter audio without requesting the next chapter",
    async (entry) => {
      await player.start(1, undefined, {
        listeningEntry: entry,
        clipOnly: true,
      });
      audio.tick(100, 100, "ended");
      expect(sdk.capture).not.toHaveBeenCalled();
      await player.start(1, undefined, { listeningEntry: entry });
      player.toggle();
      player.toggle();
      await Promise.resolve();
      audio.tick(100, 100, "ended");
      const fields = {
        mode: "narrator",
        batch: false,
        entry,
        source: "web_frontend",
      };
      expect(sdk.capture.mock.calls).toEqual([
        ["listening_started", fields],
        ["listening_finished", fields],
      ]);
    },
  );

  it("skips previews and unconfirmed playback even when timeupdate arrives first", async () => {
    for (const options of [{}, { clipOnly: true, ...single }]) {
      await player.start(1, undefined, options);
      audio.tick(100, 100);
      player.stop();
    }
    let resolve!: () => void;
    play.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await player.start(1, undefined, { batchId: "batch" });
    audio.tick(200, 200, "playing");
    audio.tick(300, 500);
    expect(spans()).toEqual([]);
    resolve();
    await Promise.resolve();
    audio.tick(200, 700);
    expect(spans()).toMatchObject([
      { startMs: 500, endMs: 700, elapsedMs: 200 },
    ]);
    expect(sdk.capture.mock.calls).toEqual([
      [
        "listening_started",
        { mode: "narrator", batch: true, source: "web_frontend" },
      ],
    ]);
    player.stop();
  });

  it("waits for the bookmark and keeps the fractional WAV tail without a timeupdate", async () => {
    const plan = chapterPlaybackPlan(chapter(), "a", 0, false);
    plan.entries[0].durationMs = 119.75;
    host.chapterAudioPlayback.mockResolvedValueOnce(plan);
    vi.spyOn(TestAudio.prototype, "load").mockImplementationOnce(() => {});
    await player.start(0, undefined, { ...single, offsetMs: 40 });
    audio.tick(30, 30);
    audio.emit("loadedmetadata");
    audio.tick(80, 120, "ended");
    expect(spans()).toMatchObject([
      { startMs: 40, endMs: 119.75, elapsedMs: 79.75, endedAt: origin + 110 },
    ]);
  });

  it("sends nothing without a release analytics configuration", async () => {
    _resetTelemetryRuntimeForTest();
    vi.mocked(desktopPostHogConfig).mockReturnValueOnce(null);
    consent(true);
    await player.start(1, undefined, single);
    audio.tick(300, 300);
    audio.tick(300, 600, "ended");
    expect(spans()).toEqual([]);
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it("does not count a repeated range after a stale position without a seek", async () => {
    await player.start(1, undefined, single);
    audio.tick(250, 250);
    audio.tick(25, 125);
    audio.tick(125, 250);
    audio.tick(250, 500);
    expect(spans()).toMatchObject([
      { startMs: 0, endMs: 250, sequence: 1 },
      { startMs: 250, endMs: 500, sequence: 2 },
    ]);
  });

  it("cuts before seeks, waits, pauses and source changes, allowing genuine replays", async () => {
    await player.start(1, undefined, { ...single, offsetMs: 1000 });
    now += 100;
    audio.currentTime = 1.1;
    player.seek(9.42); // First unit + authored silence + 9s.
    audio.seeking = true;
    audio.emit("seeking");
    audio.tick(100, 9000);
    audio.seeking = false;
    audio.emit("seeked");
    audio.tick(100, 9100);
    audio.emit("waiting");
    audio.tick(200, 9300);
    audio.tick(200, 9500);
    audio.emit("playing");
    now += 50;
    audio.currentTime = 9.55;
    player.toggle();
    now += 800;
    player.toggle();
    await Promise.resolve();
    audio.tick(100, 9650);
    player.seek(1.42);
    audio.emit("seeked");
    audio.tick(100, 1100);
    player.seek(0);
    await Promise.resolve();
    audio.tick(100, 100);
    player.stop();
    expect(
      spans().map(({ unitIndex, startMs, endMs }) => [
        unitIndex,
        startMs,
        endMs,
      ]),
    ).toEqual([
      [1, 1000, 1100],
      [1, 9000, 9100],
      [1, 9500, 9550],
      [1, 9550, 9650],
      [1, 1000, 1100],
      [0, 0, 100],
    ]);
    expect(new Set(spans().map((span) => span.session)).size).toBe(1);
    expect(sdk.capture).toHaveBeenCalledTimes(1);
  });

  it("uses advancing wall time at supported rates and rejects jumps, suspension and muted media", async () => {
    await player.start(1, undefined, single);
    audio.playbackRate = 2;
    audio.emit("ratechange");
    audio.tick(500, 1000);
    audio.playbackRate = 0.25;
    audio.emit("ratechange");
    audio.tick(2000, 1500);
    audio.tick(2001, 2000);
    audio.tick(200, 4000);
    audio.tick(200, 4000);
    audio.tick(200, 3000);
    audio.playbackRate = 4;
    audio.emit("ratechange");
    audio.tick(300, 4200);
    audio.playbackRate = 5;
    audio.emit("ratechange");
    audio.tick(100, 4700);
    audio.playbackRate = 1;
    audio.muted = true;
    audio.emit("volumechange");
    audio.tick(200, 4900);
    audio.muted = false;
    audio.emit("volumechange");
    vi.mocked(Date.now).mockReturnValueOnce(origin + now + 60_000);
    audio.tick(200, 5100);
    player.stop();
    expect(spans()).toMatchObject([
      { rate: 2, elapsedMs: 500 },
      { rate: 0.25, elapsedMs: 2000 },
      { rate: 4, elapsedMs: 300 },
    ]);
  });

  it("keeps the batch session across an automatic gap but never counts the gap", async () => {
    const options = { batchId: "batch", follow: true };
    const plan = chapterPlaybackPlan(chapter(), "a", 0, false);
    host.chapterAudioPlayback.mockResolvedValueOnce({
      ...plan,
      entries: plan.entries.slice(0, 1),
      gapIndex: 1,
    });
    await player.start(0, undefined, options);
    audio.tick(120, 120, "ended");
    now += 5000;
    await player.start(1, undefined, { ...options, afterGap: true });
    audio.tick(100, 100);
    player.stop();
    expect(spans()).toMatchObject([
      { sequence: 1, unitIndex: 0, elapsedMs: 120 },
      {
        sequence: 2,
        unitIndex: 1,
        elapsedMs: 100,
        session: spans()[0].session,
      },
    ]);
    expect(sdk.capture.mock.calls.map(([event]) => event)).toEqual([
      "listening_started",
      "listening_buffering",
    ]);
  });

  it("only starts the selected media after takeover, ignoring failed and retired elements", async () => {
    await player.start(1, undefined, single);
    const original = audio;
    const choose = (id: string) =>
      player.start(1, chapter(id), {
        ...single,
        choice: player.beginChapterChoice().signal,
        allowed: () => true,
      });
    play.mockRejectedValueOnce(new Error("failed"));
    expect(await choose("b")).toBe(false);
    original.tick(100, 100);
    play.mockImplementationOnce(async () => {
      expect(audio.muted).toBe(true);
      audio.tick(200, 200);
      original.currentTime = 0.3;
    });
    expect(await choose("c")).toBe(true);
    original.tick(100, 400);
    original.emit("ended");
    audio.tick(100, 400);
    player.stop();
    expect(spans()).toMatchObject([
      { runId: "a", sequence: 1, startMs: 0, endMs: 100 },
      { runId: "a", sequence: 2, startMs: 100, endMs: 300 },
      { runId: "c", sequence: 1, startMs: 200, endMs: 400 },
    ]);
    expect(spans()[2].session).not.toBe(spans()[0].session);
  });

  it("drops unconsented, disabled, offline and cross-epoch intervals without replay", async () => {
    consent(false);
    await player.start(1, undefined, single);
    audio.tick(100, 100);
    consent(true, true);
    audio.tick(100, 200);
    consent(true);
    audio.tick(100, 300);
    audio.tick(100, 400);
    consent(false);
    consent(true);
    audio.tick(100, 500);
    audio.tick(100, 600);
    vi.stubGlobal("navigator", { onLine: false });
    audio.tick(100, 700);
    vi.stubGlobal("navigator", { onLine: true });
    audio.tick(100, 800);
    audio.tick(100, 900);
    player.stop();
    expect(spans()).toMatchObject([
      { sequence: 1, startMs: 300, endMs: 400 },
      { sequence: 1, startMs: 500, endMs: 600 },
      { sequence: 2, startMs: 800, endMs: 900, session: spans()[1].session },
    ]);
    expect(spans()[0].session).not.toBe(spans()[1].session);
  });

  it("never awaits, retries or logs a failed IPC and retains ordinary milestones", async () => {
    host.recordCloneListening
      .mockImplementationOnce(() => {
        throw Error("private");
      })
      .mockRejectedValueOnce(Error("private"))
      .mockImplementationOnce(() => new Promise(() => {}));
    for (let i = 0; i < 3; i++) {
      await player.start(1, undefined, single);
      audio.emit("timeupdate"); // The ordinary milestone clock starts on its first sample.
      for (let second = 1; second <= 20; second++)
        audio.tick(1000, second * 1000);
      audio.emit("ended");
    }
    expect(spans()).toHaveLength(60);
    expect(
      spans()
        .slice(0, 4)
        .map((span) => span.sequence),
    ).toEqual([1, 2, 3, 4]);
    expect(
      sdk.capture.mock.calls.filter(
        ([event]) => event === "listening_milestone",
      ),
    ).toEqual([
      ["listening_milestone", { minutes: 1, source: "web_frontend" }],
    ]);
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toContain("private");
  });
});
