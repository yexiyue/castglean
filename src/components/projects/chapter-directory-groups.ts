import type { Chapter_Serialize, Volume } from "@/lib/bindings";

export type ChapterGrouping = { enabled: boolean; size: number };

export const defaultChapterGrouping: ChapterGrouping = {
  enabled: false,
  size: 100,
};
export const maxChapterGroupSize = 10_000;

type DirectoryChapter = { chapter: Chapter_Serialize; ordinal: number };
type DirectoryGroup = {
  key: string;
  label: string | { firstChapter: number; lastChapter: number };
  children: DirectoryChapter[];
};

export function directoryEntries(
  chapters: readonly Chapter_Serialize[],
  volumes: readonly Volume[],
  chapterNumbers: Readonly<Record<string, number | undefined>>,
  groupSize: number | undefined,
): (DirectoryChapter | DirectoryGroup)[] {
  const volumeTitles = new Map(volumes.map(({ id, title }) => [id, title]));
  const entries: (DirectoryChapter | DirectoryGroup)[] = [];
  let previous: { groupId: string; group: DirectoryGroup } | undefined;
  for (const [index, chapter] of chapters.entries()) {
    const row = { chapter, ordinal: index + 1 };
    const volumeTitle = volumeTitles.get(chapter.volumeId ?? "");
    const number = chapterNumbers[chapter.id];
    let groupId: string;
    let label: DirectoryGroup["label"];
    if (volumeTitle !== undefined) {
      groupId = `volume:${chapter.volumeId}`;
      label = volumeTitle;
    } else if (groupSize && number !== undefined && number > 0) {
      const firstChapter = Math.floor((number - 1) / groupSize) * groupSize + 1;
      const lastChapter = firstChapter + groupSize - 1;
      groupId = `range:${firstChapter}:${lastChapter}`;
      label = { firstChapter, lastChapter };
    } else {
      entries.push(row);
      previous = undefined;
      continue;
    }

    // Group adjacent chapters only. A recurring volume or range starts a new row
    // when merging it with an earlier occurrence would reorder the directory.
    if (previous?.groupId !== groupId) {
      const group = { key: `${groupId}:${chapter.id}`, label, children: [] };
      entries.push(group);
      previous = { groupId, group };
    }
    previous.group.children.push(row);
  }
  return entries;
}
