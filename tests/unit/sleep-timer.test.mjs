import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pauseForSleep } from "../../src/hooks/use-sleep-timer";
import { commands } from "../../src/lib/bindings";
import {
  chapterPlaybackIntent,
  claimChapterPlayback,
  pauseChapterPlayback,
  releaseChapterPlayback,
} from "../../src/lib/chapter-playback";
import * as ahead from "../../src/lib/listening-ahead";
import {
  cancelSleepTimer,
  checkSleepDeadline,
  connectSleepTimer,
  setSleepStopGeneration,
  sleepAtChapterEnd,
  sleepTimerSnapshot,
  startSleepTimer,
  subscribeSleepTimer,
} from "../../src/lib/sleep-timer";

let disconnect, expire, media;
beforeEach(() => {
  vi.useFakeTimers();
  expire = vi.fn(async () => {});
  disconnect = connectSleepTimer(expire);
  media = { pause: vi.fn(), currentTime: 42 };
  claimChapterPlayback(media);
});
afterEach(() => {
  releaseChapterPlayback(media);
  disconnect();
  cancelSleepTimer();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each([15, 30, 60])(
  "keeps the %i minute deadline across toolbar changes",
  (minutes) => {
    const first = vi.fn();
    const leave = subscribeSleepTimer(first);
    startSleepTimer({ minutes });
    const initial = sleepTimerSnapshot();
    leave();
    vi.advanceTimersByTime(minutes * 60_000 - 1);
    expect(sleepAtChapterEnd()).toBe(false);
    expect(sleepTimerSnapshot()).toBe(initial);
    const second = vi.fn();
    const unsubscribe = subscribeSleepTimer(second);
    vi.advanceTimersByTime(1);
    unsubscribe();
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(expire).toHaveBeenCalledExactlyOnceWith(false);
    expect(sleepTimerSnapshot().timer).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("consumes a late deadline before scheduling the next chapter, exactly once", () => {
  startSleepTimer({ minutes: 15 });
  setSleepStopGeneration(true);
  vi.setSystemTime(Date.now() + 16 * 60_000);
  expect(sleepAtChapterEnd()).toBe(true);
  expect(checkSleepDeadline()).toBe(false);
  expect(sleepAtChapterEnd()).toBe(false);
  vi.advanceTimersByTime(60_000);
  expect(expire).toHaveBeenCalledExactlyOnceWith(true);
});

it("rechecks the wall clock after sleep even if the window kept focus", () => {
  startSleepTimer({ minutes: 60 });
  vi.setSystemTime(Date.now() + 61 * 60_000);
  vi.advanceTimersByTime(1000);
  expect(expire).toHaveBeenCalledTimes(1);
});

it("counts the current chapter, expires once, and forgets the stop option", () => {
  setSleepStopGeneration(true);
  startSleepTimer({ chapters: 3 });
  expect(sleepAtChapterEnd()).toBe(false);
  expect(sleepTimerSnapshot().timer).toEqual({ chapters: 2 });
  expect(sleepAtChapterEnd()).toBe(false);
  expect(sleepAtChapterEnd()).toBe(true);
  expect(sleepAtChapterEnd()).toBe(false);
  expect(expire).toHaveBeenCalledExactlyOnceWith(true);
  startSleepTimer({ chapters: 1 });
  expect(sleepAtChapterEnd()).toBe(true);
  expect(expire).toHaveBeenLastCalledWith(false);
});

it("does not let invalid input, replaced timeouts or cancellation trigger sleep", () => {
  startSleepTimer({ minutes: 15 });
  startSleepTimer({ chapters: 2 });
  for (const chapters of [0, -1, 1.5, NaN, Infinity])
    startSleepTimer({ chapters });
  vi.advanceTimersByTime(16 * 60_000);
  expect(sleepTimerSnapshot().timer).toEqual({ chapters: 2 });
  cancelSleepTimer();
  expect(sleepAtChapterEnd()).toBe(false);
  startSleepTimer({ minutes: 30 });
  cancelSleepTimer();
  vi.advanceTimersByTime(31 * 60_000);
  expect(expire).not.toHaveBeenCalled();
});

function session(continuousControl) {
  const pending = new AbortController();
  const player = {
    state: { target: { projectId: "playing" } },
    beginChapterChoice: () => {
      pending.abort();
      return new AbortController();
    },
    stop: vi.fn(),
    toggle: vi.fn(),
    continuousControl,
  };
  return { player, pending };
}

it("invalidates late starts and pauses in place without resuming an already paused batch", async () => {
  const control = { paused: true, toggle: vi.fn() };
  const { player, pending } = session(control);
  const before = chapterPlaybackIntent();
  const read = vi.spyOn(commands, "listeningBatchStatus");
  const suspend = vi.spyOn(ahead, "suspendPreparation");
  await pauseForSleep(player, false);
  expect(pending.signal.aborted).toBe(true);
  expect(chapterPlaybackIntent()).toBeGreaterThan(before);
  expect(media.pause).toHaveBeenCalledOnce();
  expect(media.currentTime).toBe(42);
  expect(player.stop).not.toHaveBeenCalled();
  expect(player.toggle).not.toHaveBeenCalled();
  expect(control.toggle).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(suspend).not.toHaveBeenCalled();
});

it("suspends a waiting cursor immediately and stops the active batch only once", async () => {
  const control = {
    paused: false,
    projectId: "waiting",
    toggle: vi.fn(pauseChapterPlayback),
  };
  const suspend = vi
    .spyOn(ahead, "suspendPreparation")
    .mockImplementation(() => {});
  const { player } = session(control);
  player.state = {};
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue({
    id: "batch",
    projectId: "waiting",
    status: "running",
    chapters: [{ runId: "run" }],
  });
  vi.spyOn(commands, "chapterAudioActive").mockResolvedValue({
    id: "run",
    projectId: "waiting",
    status: "running",
  });
  const stop = vi.spyOn(commands, "listeningBatchStop").mockResolvedValue(null);
  const cancel = vi.spyOn(commands, "chapterAudioCancel");
  const done = pauseForSleep(player, true);
  expect(control.toggle).toHaveBeenCalledOnce();
  expect(media.pause).toHaveBeenCalledOnce();
  expect(suspend).toHaveBeenCalledExactlyOnceWith("waiting");
  await done;
  expect(stop).toHaveBeenCalledExactlyOnceWith("waiting", "batch");
  expect(cancel).not.toHaveBeenCalled();
});

it("cancels pending starts without looking up an unrelated book while idle", async () => {
  const { player, pending } = session();
  player.state = {};
  const before = chapterPlaybackIntent();
  const read = vi.spyOn(commands, "listeningBatchStatus");
  const active = vi.spyOn(commands, "chapterAudioActive");
  await pauseForSleep(player, true);
  expect(pending.signal.aborted).toBe(true);
  expect(chapterPlaybackIntent()).toBeGreaterThan(before);
  expect(read).not.toHaveBeenCalled();
  expect(active).not.toHaveBeenCalled();
});

it("does not report a late failure as a failure of a replacement timer", async () => {
  expire.mockRejectedValueOnce(new Error("old failure"));
  startSleepTimer({ chapters: 1 });
  expect(sleepAtChapterEnd()).toBe(true);
  startSleepTimer({ minutes: 15 });
  await vi.advanceTimersByTimeAsync(0);
  expect(sleepTimerSnapshot().stopFailed).toBe(false);
  expect(sleepTimerSnapshot().timer.deadline).toBe(Date.now() + 15 * 60_000);
});

it("uses the playing book at expiry and ignores foreign tasks", async () => {
  const { player } = session({
    projectId: "other",
    paused: true,
    toggle: vi.fn(),
  });
  const read = vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue({
    id: "foreign",
    projectId: "other",
    status: "running",
    chapters: [],
  });
  vi.spyOn(commands, "chapterAudioActive").mockResolvedValue({
    id: "queued",
    projectId: "playing",
    status: "queued",
  });
  const cancel = vi
    .spyOn(commands, "chapterAudioCancel")
    .mockResolvedValue(null);
  const stop = vi.spyOn(commands, "listeningBatchStop");
  await pauseForSleep(player, true);
  expect(read).toHaveBeenCalledWith("playing", null);
  expect(cancel).toHaveBeenCalledExactlyOnceWith("queued");
  expect(stop).not.toHaveBeenCalled();
});

it("reports a generation stop failure without undoing sleep", async () => {
  const { player } = session();
  vi.spyOn(commands, "listeningBatchStatus").mockRejectedValue(
    new Error("offline"),
  );
  vi.spyOn(commands, "chapterAudioActive").mockResolvedValue(null);
  disconnect();
  disconnect = connectSleepTimer((stop) => pauseForSleep(player, stop));
  setSleepStopGeneration(true);
  startSleepTimer({ chapters: 1 });
  expect(sleepAtChapterEnd()).toBe(true);
  expect(media.pause).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(0);
  expect(sleepTimerSnapshot()).toMatchObject({ timer: null, stopFailed: true });
});

it("stops preparation for the last timed book after its audio ended", async () => {
  const { player } = session();
  player.state.target = undefined;
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue({
    id: "batch",
    projectId: "ended",
    status: "running",
    chapters: [],
  });
  vi.spyOn(commands, "chapterAudioActive").mockResolvedValue(null);
  const stop = vi.spyOn(commands, "listeningBatchStop").mockResolvedValue(null);
  await pauseForSleep(player, true, "ended");
  expect(stop).toHaveBeenCalledExactlyOnceWith("ended", "batch");
});
