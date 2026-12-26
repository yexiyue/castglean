import type {
  ChapterAudioStatusView_Serialize,
  ChapterAudioUnitView_Serialize,
  ListeningBookmark,
  Playback_Serialize,
} from "./bindings";

/**
 * 整章播放与音色试听互斥：同一时间至多一个音源。
 * 章节播放条登记自己的 audio 元素；试听播放器开始前调用暂停。
 */
let current: HTMLAudioElement | null = null;
let playbackIntent = 0;
let currentRun: string | undefined;
let preparing = 0;
let cleaning: Promise<unknown> | undefined;

// Only the player knows about uncommitted candidates. Keep the run passed to
// the host fixed for the whole cleanup, including any asynchronous media load.
export async function prepareChapterPlayback(start: () => Promise<boolean>) {
  preparing++;
  try {
    if (cleaning) await cleaning.catch(() => {});
    return await start();
  } finally {
    preparing--;
  }
}

export async function cleanIdleRecordings(
  activeRunId: string | undefined,
  clean: () => Promise<number>,
) {
  if (preparing || cleaning || (currentRun && currentRun !== activeRunId))
    throw "conflict";
  try {
    const result = clean();
    cleaning = result;
    return await result;
  } finally {
    cleaning = undefined;
  }
}

export function chapterPlaybackIntent() {
  return playbackIntent;
}

export function requestChapterPlayback() {
  return ++playbackIntent;
}

export function claimChapterPlayback(audio: HTMLAudioElement, runId: string) {
  currentRun = runId;
  playbackIntent++;
  if (current && current !== audio) current.pause();
  current = audio;
}

export function releaseChapterPlayback(audio: HTMLAudioElement) {
  if (current !== audio) return;
  current = null;
  currentRun = undefined;
}

export function pauseChapterPlayback() {
  playbackIntent++;
  current?.pause();
}

/** 参与顺序时间轴的最小单元形状：有音频（durationMs）即可播。 */
export interface TimedUnit {
  index: number;
  durationMs: number | null;
  mediaId: string | null;
  status?: string;
}

export interface TimelineEntry<T extends TimedUnit> {
  unit: T;
  start: number;
  end: number;
}

/**
 * 单元在整章/连播时间轴中的起止时间（秒）；只统计实际产出音频的单元，
 * 空白透明通过；失败、缺失与未生成单元终止连续区间。
 */
export function unitTimeline<T extends TimedUnit>(
  units: T[],
): TimelineEntry<T>[] {
  let cursor = 0;
  const timeline = [];
  for (const unit of units) {
    if (unit.status === "empty") continue;
    if (
      unit.durationMs == null ||
      unit.mediaId == null ||
      !Number.isFinite(unit.durationMs) ||
      unit.durationMs < 0
    )
      break;
    const start = cursor;
    cursor += unit.durationMs / 1000;
    timeline.push({ unit, start, end: cursor });
  }
  return timeline;
}

export function timelineTotal(timeline: TimelineEntry<TimedUnit>[]): number {
  return timeline.length ? timeline[timeline.length - 1].end : 0;
}

/** 播放时间（秒）→ 所在单元条目；超出末尾（已播完）返回 null。 */
export function timelineAt<T extends TimedUnit>(
  timeline: TimelineEntry<T>[],
  time: number,
): TimelineEntry<T> | null {
  if (!Number.isFinite(time) || time < 0) return null;
  return timeline.find((entry) => time < entry.end) ?? null;
}

export type PlaybackUnit = ChapterAudioUnitView_Serialize & {
  pauseAfter?: number | null;
  // A bookmark counts from the spoken unit through any following silence.
  bookmarkBaseMs: number;
};

export function bookmarkOffset(
  entry: TimelineEntry<PlaybackUnit>,
  localSeconds: number,
) {
  return Math.round(entry.unit.bookmarkBaseMs + localSeconds * 1000);
}

/** Use the next contiguous clip at an exact boundary. A missing clip is not a skip. */
export function bookmarkStart(
  status: ChapterAudioStatusView_Serialize,
  { unitIndex, offsetMs }: Pick<ListeningBookmark, "unitIndex" | "offsetMs">,
) {
  const index = status.units.findIndex((item) => item.index === unitIndex);
  const unit = status.units[index];
  if (!unit?.mediaId || unit.status !== "done" || !unit.durationMs) return null;
  const pause = status.arrangement.pauses.find(
    (item) => item.afterIndex === unitIndex,
  );
  if (offsetMs < unit.durationMs + (pause?.durationMs ?? 0))
    return { unit, offsetMs, atEnd: false };
  const following = status.units
    .slice(index + 1)
    .find((item) => item.status !== "empty");
  if (following?.status === "done" && following.mediaId)
    return { unit: following, offsetMs: 0, atEnd: false };
  // If there is no playable successor, replay the last spoken unit.
  return { unit, offsetMs: 0, atEnd: !following };
}

function playbackTimeline(
  units: ChapterAudioUnitView_Serialize[],
  plan: Playback_Serialize,
) {
  const byIndex = new Map(units.map((unit) => [unit.index, unit]));
  const media: PlaybackUnit[] = [];
  for (const [index, item] of plan.entries.entries()) {
    const source = byIndex.get(item.unitIndex);
    if (source)
      media.push({
        ...source,
        mediaId: item.mediaId,
        durationMs: item.durationMs,
        pauseAfter: item.pauseAfter,
        bookmarkBaseMs:
          item.pauseAfter == null
            ? 0
            : (plan.entries[index - 1]?.durationMs ?? 0),
      });
  }
  return unitTimeline(media);
}

/** Extend a continuous plan only when each original clip and pause still has the same identity.
 * Reuse the existing entries so advancing and seeking keep the current media and local offset. */
export function extendPlaybackTimeline(
  previous: TimelineEntry<PlaybackUnit>[],
  units: ChapterAudioUnitView_Serialize[],
  plan: Playback_Serialize,
) {
  if (!previous.length || plan.entries.length <= previous.length) return null;
  for (const [index, entry] of previous.entries()) {
    const item = plan.entries[index];
    if (
      item.unitIndex !== entry.unit.index ||
      item.mediaId !== entry.unit.mediaId ||
      item.pauseAfter !== entry.unit.pauseAfter ||
      item.durationMs !== entry.unit.durationMs
    )
      return null;
  }
  const next = playbackTimeline(units, plan);
  if (next.length !== plan.entries.length) return null;
  return previous.concat(next.slice(previous.length));
}

/** Map a saved unit offset or a seek on the chapter clock into the frozen media plan. */
export function resolvePlaybackStart(
  units: ChapterAudioUnitView_Serialize[],
  plan: Playback_Serialize,
  {
    unitIndex,
    offsetMs,
    pausedAt,
  }: { unitIndex: number; offsetMs: number; pausedAt?: number },
) {
  const timeline = playbackTimeline(units, plan);
  let entry: TimelineEntry<PlaybackUnit> | undefined;
  let local: number;
  if (pausedAt !== undefined) {
    entry = timelineAt(timeline, pausedAt) ?? timeline.at(-1);
    if (!entry) return null;
    local = pausedAt - entry.start;
  } else {
    const voiceIndex = timeline.findIndex(
      ({ unit }) => unit.index === unitIndex && unit.pauseAfter == null,
    );
    entry = timeline[voiceIndex];
    if (!entry) return null;
    const silence = timeline[voiceIndex + 1];
    if (
      silence?.unit.pauseAfter === unitIndex &&
      offsetMs >= silence.unit.bookmarkBaseMs
    )
      entry = silence;
    local = (offsetMs - entry.unit.bookmarkBaseMs) / 1000;
  }
  const mediaId = entry.unit.mediaId;
  if (!mediaId) return null;
  return {
    timeline,
    entry,
    mediaId,
    duration: timelineTotal(timeline),
    local: Math.max(0, Math.min(local, entry.end - entry.start)),
  };
}

export function formatClock(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}
