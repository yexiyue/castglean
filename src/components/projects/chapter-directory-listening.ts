import type { ListeningManagement } from "@/hooks/use-listening-management";
import type { BatchChapter_Serialize, BatchStatus } from "@/lib/bindings";
import type { directoryEntries } from "./chapter-directory-groups";

export type DirectoryFilter =
  | "all"
  | "recent"
  | "playable"
  | "missing"
  | "generating"
  | "failed"
  | "unfinished";

type Entries = ReturnType<typeof directoryEntries>;
type ChapterEntry = Extract<Entries[number], { chapter: unknown }>;
export type HistoryEntry = ListeningManagement["history"][number];

export function processingChapter(
  item: BatchChapter_Serialize,
  status: BatchStatus | undefined,
) {
  return (
    status === "running" &&
    (item.stage === "checking" ||
      item.stage === "analyzing" ||
      item.stage === "casting" ||
      item.stage === "generating" ||
      item.stage === "waiting_for_audio")
  );
}

export function filteredDirectory(
  entries: Entries,
  filter: DirectoryFilter,
  playable: ReadonlySet<string> | undefined,
  history: ReadonlyMap<string, HistoryEntry>,
  stages: ReadonlyMap<string, BatchChapter_Serialize>,
  status: BatchStatus | undefined,
): Entries {
  if (!playable || filter === "all") return entries;
  if (filter === "recent") {
    // Keep host recency order but use current titles and original ordinals.
    const chapters = new Map<string, ChapterEntry>();
    for (const entry of entries) {
      if ("chapter" in entry) chapters.set(entry.chapter.id, entry);
      else for (const row of entry.children) chapters.set(row.chapter.id, row);
    }
    const recent: ChapterEntry[] = [];
    for (const id of history.keys()) {
      const row = chapters.get(id);
      if (row) recent.push(row);
    }
    return recent;
  }

  function matches({ chapter: { id } }: ChapterEntry) {
    const item = stages.get(id);
    switch (filter) {
      case "playable":
        return playable?.has(id);
      case "missing":
        return !playable?.has(id);
      case "generating":
        return item && processingChapter(item, status);
      case "failed":
        return item?.stage === "failed";
      case "unfinished":
        return history.get(id)?.finished === false;
    }
  }

  const result: Entries = [];
  for (const entry of entries) {
    if ("chapter" in entry) {
      if (matches(entry)) result.push(entry);
    } else {
      const children = entry.children.filter(matches);
      if (children.length) result.push({ ...entry, children });
    }
  }
  return result;
}

export function previousListeningChapter(
  recent: Entries,
  currentId: string | undefined,
  history: ReadonlyMap<string, HistoryEntry>,
  playable: ReadonlySet<string>,
) {
  if (!currentId) return;
  for (const entry of recent) {
    if (!("chapter" in entry)) continue;
    const { chapter } = entry;
    const record = history.get(chapter.id);
    if (
      chapter.id !== currentId &&
      record?.bookmark &&
      !record.finished &&
      playable.has(chapter.id)
    ) {
      return chapter;
    }
  }
}
