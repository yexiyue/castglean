import { afterEach, expect, it, vi } from "vitest";
import { commands } from "../../src/lib/bindings";
import {
  missingWindow,
  prepareAhead,
  suspendPreparation,
} from "../../src/lib/listening-ahead";

afterEach(() => vi.restoreAllMocks());
const chapters = Array.from({ length: 9 }, (_, i) => ({ id: String(i + 1) }));

it("limits generation to the requested window and skips ready or planned edges", () => {
  expect(
    missingWindow(chapters, "1", 5, ["2", "6"], {
      chapters: [{ chapterId: "3" }],
    }),
  ).toEqual({ chapterId: "4", count: 2 });
  expect(missingWindow(chapters, "8", 5, [], null)).toEqual({
    chapterId: "9",
    count: 1,
  });
  for (const count of [0, -1, 21, 1.1])
    expect(missingWindow(chapters, "3", count, [], null)).toBeUndefined();
  expect(missingWindow(chapters, "1", 2, ["2", "3"], null)).toBeUndefined();
  expect(missingWindow(chapters, "9", 3, [], null)).toBeUndefined();
});

it("never starts production after manual suspension, disabled settings or a pending stale read", async () => {
  const read = vi.spyOn(commands, "listeningAhead").mockResolvedValue(0);
  const start = vi.spyOn(commands, "listeningBatchStart");
  await prepareAhead("book", "1", "narrator", () => true);
  let allowed = true;
  read.mockImplementation(async () => {
    allowed = false;
    return 5;
  });
  await prepareAhead("book", "2", "narrator", () => allowed);
  suspendPreparation("book");
  await prepareAhead("book", "3", "narrator", () => true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(start).not.toHaveBeenCalled();
});

for (const active of [true, false]) {
  it(`prepares only the missing range while a plan is active=${active}`, async () => {
    const projectId = "ahead";
    const mode = "narrator";
    const batch = {
      projectId,
      id: "current",
      status: "running",
      mode,
      chapters: [{ chapterId: "3" }],
    };
    vi.spyOn(commands, "listeningAhead").mockResolvedValue(3);
    vi.spyOn(commands, "localProjectSnapshot").mockResolvedValue({
      id: projectId,
      chapters,
    });
    vi.spyOn(commands, "listeningLibrary").mockResolvedValue({
      ahead: 3,
      playable: ["2"],
    });
    vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(
      active ? batch : null,
    );
    vi.spyOn(commands, "bookAudioSettings").mockResolvedValue({
      preferences: { mode, voice: null },
    });
    const edit = vi
      .spyOn(commands, "listeningBatchEdit")
      .mockResolvedValue(batch);
    const start = vi
      .spyOn(commands, "listeningBatchStart")
      .mockImplementation(async (input) => ({
        ...batch,
        id: input.requestId,
        total: input.target.count,
      }));
    await prepareAhead(projectId, "1", mode, () => true);
    if (active) {
      expect(edit).toHaveBeenCalledWith(projectId, "current", {
        kind: "append",
        chapterId: "4",
        count: 1,
      });
      expect(start).not.toHaveBeenCalled();
    } else {
      expect(start).toHaveBeenCalledWith(
        expect.objectContaining({
          firstChapterId: "3",
          target: { kind: "prepare_range", count: 2 },
        }),
      );
      expect(edit).not.toHaveBeenCalled();
    }
  });
}

it("uses a successor that finished while checking for an adopted recording", async () => {
  const { preparedSuccessor } = await import("../../src/lib/listening-ahead");
  const batch = {
    mode: "narrator",
    id: "last",
    status: "finished",
    chapters: [{ chapterId: "2", stage: "completed", runId: "run-2" }],
  };
  vi.spyOn(commands, "listeningAhead").mockResolvedValue(1);
  vi.spyOn(commands, "bookAudioSettings").mockResolvedValue({
    preferences: { playback: "continuous" },
  });
  vi.spyOn(commands, "localProjectSnapshot").mockResolvedValue({
    id: "race",
    chapters,
  });
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(batch);
  const next = () => preparedSuccessor("race", "1", "narrator");
  expect(await next()).toEqual({ batchId: "last", chapterId: "2", index: 0 });
  batch.chapters[0].stage = "failed";
  expect(await next()).toBeUndefined();
  batch.chapters[0].stage = "reused";
  batch.status = "stopped";
  expect(await next()).toBeUndefined();
});

it("a stop from any playback surface blocks a deferred lookahead", async () => {
  const { stopListeningBatch } = await import("../../src/lib/listening-ahead");
  const stop = vi.spyOn(commands, "listeningBatchStop").mockResolvedValue(null);
  const read = vi.spyOn(commands, "listeningAhead").mockResolvedValue(2);
  await stopListeningBatch("stopping", "batch");
  await prepareAhead("stopping", "1", "narrator", () => true);
  expect(stop).toHaveBeenCalledExactlyOnceWith("stopping", "batch");
  expect(read).not.toHaveBeenCalled();
});
