import type { ChapterAudioStatusView_Serialize, Playback_Serialize } from "../../src/lib/bindings";

export function chapterPlaybackPlan(
  status: Pick<ChapterAudioStatusView_Serialize, "units" | "arrangement"> | null,
  runId: string,
  fromIndex: number,
  clipOnly: boolean,
): Playback_Serialize {
  const entries: Playback_Serialize["entries"] = [];
  let gapIndex: number | null = null;
  let chapterClock = true;
  for (const unit of status?.units ?? []) {
    if (unit.status === "empty" || (clipOnly && unit.index !== fromIndex)) continue;
    if (!unit.mediaId || unit.status !== "done") {
      if (unit.index < fromIndex) {
        entries.length = 0;
        chapterClock = false;
        continue;
      }
      gapIndex = unit.index;
      break;
    }
    entries.push({ unitIndex: unit.index, pauseAfter: null, mediaId: unit.mediaId, durationMs: unit.durationMs });
    if (clipOnly) break;
    const pause = status?.arrangement?.pauses.find((item) => item.afterIndex === unit.index);
    if (pause) entries.push({ unitIndex: unit.index, pauseAfter: unit.index, mediaId: `silence-${unit.index}`, durationMs: pause.durationMs });
  }
  return { runId, revision: status?.arrangement?.revision ?? 0, chapterClock, entries, gapIndex };
}
