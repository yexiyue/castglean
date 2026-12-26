import { expect, test } from "vitest";
import type { BatchChapter_Serialize, BatchStatus } from "@/lib/bindings";
import { directoryEntries } from "./chapter-directory-groups";
import {
  type DirectoryFilter,
  filteredDirectory,
  type HistoryEntry,
  previousListeningChapter,
} from "./chapter-directory-listening";

const entries = directoryEntries(
  ["a", "b", "c", "d"].map((id, index) => ({
    id,
    sourceId: "s",
    title: id,
    start: index,
    end: index + 1,
    heading: null,
    volumeId: null,
    predecessorIds: [],
  })),
  [],
  { a: 1, b: 2, c: 3, d: 4 },
  2,
);
const history = new Map<string, HistoryEntry>(
  ["c", "removed", "b"].map((chapterId) => [
    chapterId,
    { chapterId, finished: chapterId === "b", bookmark: null },
  ]),
);
const stages = new Map<string, BatchChapter_Serialize>();
for (const [chapterId, stage] of [
  ["a", "queued"],
  ["b", "failed"],
  ["c", "generating"],
] as const) {
  stages.set(chapterId, {
    chapterId,
    title: chapterId,
    stage,
    runId: null,
    error: null,
  });
}
function rows(filter: DirectoryFilter, status: BatchStatus = "running") {
  return filteredDirectory(
    entries,
    filter,
    new Set(["b"]),
    history,
    stages,
    status,
  );
}
function ordinals(filter: DirectoryFilter) {
  return rows(filter).flatMap((entry) =>
    "chapter" in entry
      ? [entry.ordinal]
      : entry.children.map((row) => row.ordinal),
  );
}

test("recent listening follows history order without stale chapters or renumbering", () => {
  expect(ordinals("recent")).toEqual([3, 2]);
  expect(rows("recent").every((row) => "chapter" in row)).toBe(true);
  expect(ordinals("unfinished")).toEqual([3]);
  expect(rows("all")).toBe(entries);
});

test("availability, history and batch failure are independent and empty groups disappear", () => {
  expect(ordinals("playable")).toEqual([2]);
  expect(ordinals("missing")).toEqual([1, 3, 4]);
  expect(ordinals("failed")).toEqual([2]);
  expect(rows("failed")).toHaveLength(1);
  expect(rows("failed")[0]).toMatchObject({ key: "range:1:2:a" });
  expect(ordinals("all")).toEqual([1, 2, 3, 4]);
});

test("waiting in the queue or stopping the batch never counts as active production", () => {
  expect(ordinals("generating")).toEqual([3]);
  for (const status of ["stopped", "interrupted", "finished"] as const) {
    expect(rows("generating", status)).toEqual([]);
  }
});

test("returning from a jump skips the current, finished and unavailable chapters", () => {
  const recent = new Map<string, HistoryEntry>();
  for (const chapterId of ["d", "c", "b", "a"]) {
    recent.set(chapterId, {
      chapterId,
      finished: chapterId === "c",
      bookmark: {
        projectId: "book",
        chapterId,
        chapterTitle: chapterId,
        runId: chapterId,
        unitIndex: 1,
        offsetMs: 900,
      },
    });
  }
  const playable = new Set(["a", "c", "d"]);
  const view = filteredDirectory(
    entries,
    "recent",
    playable,
    recent,
    stages,
    "running",
  );
  expect(previousListeningChapter(view, "d", recent, playable)?.id).toBe("a");
  playable.delete("a");
  expect(previousListeningChapter(view, "d", recent, playable)).toBeUndefined();
  expect(
    previousListeningChapter(view, undefined, recent, playable),
  ).toBeUndefined();
});
