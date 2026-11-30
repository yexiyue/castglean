import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  type ChapterAudioStatusView_Serialize as StatusView,
} from "@/lib/bindings";
import {
  chapterPlaybackIntent,
  claimChapterPlayback,
  releaseChapterPlayback,
  requestChapterPlayback,
  type TimelineEntry,
  timelineAt,
  timelineTotal,
  unitTimeline,
} from "@/lib/chapter-playback";

type Unit = StatusView["units"][number] & { pauseAfter?: number | null };
const PROTOCOL = "chapter-audio";

export interface ChapterPlayerState {
  /** 播放会话存在；false 表示空闲（无 audio 源）。 */
  active: boolean;
  playing: boolean;
  bufferIntent?: number;
  continueBook?: boolean;
  finishedChapter?: {
    target: NonNullable<ChapterPlayerState["target"]>;
    mode: StatusView["run"]["mode"];
    intent: number;
  };
  batchId?: string;
  finishedBatchChapter?: { batchId: string; runId: string; intent: number };
  offsetMs?: number;
  /** 会话时间轴上的当前位置与总时长（秒）。 */
  time: number;
  duration: number;
  clock: "chapter" | "range" | "clip";
  /** 正在播放的单元（跟读高亮与控制条信息源）；会话空闲为 null。 */
  unit: Unit | null;
  failed: boolean;
  pauseAfter?: number | null;
  gapIndex?: number | null;
  stoppedAfterIndex?: number;
  revision?: number;
  fromIndex?: number;
  toIndex?: number;
  target?: {
    projectId: string;
    chapterId: string;
    chapterTitle: string;
    mode: StatusView["run"]["mode"];
    runId: string;
  };
}

const IDLE: ChapterPlayerState = {
  active: false,
  playing: false,
  time: 0,
  duration: 0,
  clock: "chapter",
  unit: null,
  failed: false,
};

interface Session {
  continueBook: boolean;
  mode: StatusView["run"]["mode"];
  batchId?: string;
  follow: boolean;
  runId: string;
  projectId: string;
  chapterId: string;
  target: NonNullable<ChapterPlayerState["target"]>;
  /** 起播时冻结的连续队列，可能包含所选单元之前的音频。 */
  timeline: TimelineEntry<Unit>[];
  duration: number;
  gapIndex: number | null;
  revision: number;
  resume?: GapResume;
}

interface GapResume {
  checkpoint: ChapterPlayerState;
  onStarted: () => void;
}

/**
 * 章节播放会话：从任意已生成单元起播，按正文顺序连播到已生成末尾。
 * 播放宿主冻结的 audio/silence 队列，静音同样使用真实媒体时钟。
 * 只消费宿主快照（units + 产物身份），不持有宿主状态投影。
 */
export function useChapterPlayer(
  status: StatusView | null,
  options: {
    stopOthers?: () => unknown;
    monitor?: boolean;
  } = {},
) {
  const [state, setState] = useState<ChapterPlayerState>(IDLE);
  const statusRef = useRef(status);
  statusRef.current = status;
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const playRequestRef = useRef(0);
  const sessionRef = useRef<Session | null>(null);
  const entryRef = useRef<TimelineEntry<Unit> | null>(null);
  /** 当前源对应的媒体身份；跨单元定位时据此判断是否需要换源。 */
  const sourceIdRef = useRef<string | null>(null);
  /** 换源后的定位值，loadedmetadata 就绪时应用。 */
  const pendingSeekRef = useRef<number | null>(null);
  const stopOthersRef = useRef(options.stopOthers);
  stopOthersRef.current = options.stopOthers;

  const patch = useCallback((next: Partial<ChapterPlayerState>) => {
    setState((current) => ({ ...current, ...next }));
  }, []);

  const reportTime = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    const entry = entryRef.current;
    if (!audio || !session || !entry || pendingSeekRef.current !== null) return;
    const time = Math.min(entry.end, entry.start + audio.currentTime);
    const { unit } = entry;
    setState((current) => ({
      ...current,
      time,
      offsetMs: Math.round((time - entry.start) * 1000),
      unit,
      pauseAfter: unit.pauseAfter,
    }));
  }, []);

  const stop = useCallback(() => {
    playRequestRef.current++;
    sessionRef.current = null;
    entryRef.current = null;
    pendingSeekRef.current = null;
    sourceIdRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      releaseChapterPlayback(audio);
      audio.removeAttribute("src");
      audio.load();
    }
    setState(IDLE);
  }, []);

  const failPlayback = useCallback(() => {
    const checkpoint = sessionRef.current?.resume?.checkpoint ?? IDLE;
    stop();
    setState({ ...checkpoint, failed: true });
  }, [stop]);

  const playOrFail = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) return;
    const request = ++playRequestRef.current;
    patch({ failed: false });
    audio.play().then(
      () => {
        if (request !== playRequestRef.current || !session.resume) return;
        const { onStarted } = session.resume;
        session.resume = undefined;
        onStarted();
        patch({ gapIndex: null, stoppedAfterIndex: undefined });
      },
      () => {
        if (request === playRequestRef.current) failPlayback();
      },
    );
  }, [failPlayback, patch]);

  /** 换源前冻结播放意图；load 会重置媒体的 paused 状态。 */
  const load = useCallback(
    (
      audio: HTMLAudioElement,
      mediaId: string,
      seekTo: number,
      playing: boolean,
    ) => {
      playRequestRef.current++;
      pendingSeekRef.current = seekTo;
      sourceIdRef.current = mediaId;
      try {
        audio.src = convertFileSrc(mediaId, PROTOCOL);
        audio.load();
        if (playing) playOrFail();
      } catch {
        failPlayback();
      }
    },
    [failPlayback, playOrFail],
  );

  const advance = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) {
      stop();
      return;
    }
    const current = entryRef.current;
    // 只推进起播时已就绪的队列，不把后续生成的单元加入会话。
    const next = current
      ? session.timeline[session.timeline.indexOf(current) + 1]
      : session.timeline[0];
    if (!next || next.unit.mediaId == null) {
      stop();
      if (session.gapIndex != null && current)
        patch({
          batchId: session.batchId,
          continueBook: session.continueBook,
          bufferIntent: session.follow ? chapterPlaybackIntent() : undefined,
          gapIndex: session.gapIndex,
          stoppedAfterIndex: current.unit.index,
          target: session.target,
          revision: session.revision,
        });
      else if (session.batchId && current)
        patch({
          target: session.target,
          finishedBatchChapter: {
            batchId: session.batchId,
            runId: session.runId,
            intent: chapterPlaybackIntent(),
          },
        });
      else if (session.continueBook && current)
        patch({
          target: session.target,
          finishedChapter: {
            target: session.target,
            mode: session.mode,
            intent: chapterPlaybackIntent(),
          },
        });
      return;
    }
    entryRef.current = next;
    setState((current) => ({
      ...current,
      time: next.start,
      offsetMs: 0,
      unit: next.unit,
      pauseAfter: next.unit.pauseAfter,
    }));
    load(audio, next.unit.mediaId, 0, true);
  }, [load, stop, patch]);

  const ensureAudio = useCallback(() => {
    const existing = audioRef.current;
    if (existing) return existing;
    const element = new Audio();
    element.preload = "auto";
    element.addEventListener("timeupdate", reportTime);
    element.addEventListener("play", () => {
      if (sessionRef.current) patch({ playing: true });
    });
    element.addEventListener("pause", () => {
      if (sessionRef.current) patch({ playing: false });
    });
    element.addEventListener("ended", advance);
    element.addEventListener("error", () => {
      if (sessionRef.current) failPlayback();
    });
    element.addEventListener("loadedmetadata", () => {
      if (pendingSeekRef.current != null) {
        try {
          element.currentTime = pendingSeekRef.current;
        } catch {
          // 元数据不足时放弃本次定位，从单元头播放。
        }
        pendingSeekRef.current = null;
        reportTime();
      }
    });
    audioRef.current = element;
    return element;
  }, [advance, failPlayback, patch, reportTime]);

  /** 从已完成单元起播，或仅试听该单元。 */
  const start = useCallback(
    async (
      unitIndex: number,
      alternate?: typeof statusRef.current,
      {
        follow = false,
        continueBook = false,
        clipOnly = false,
        resume,
        offsetMs = 0,
        batchId,
        allowed,
      }: {
        batchId?: string;
        allowed?: () => boolean;
        follow?: boolean;
        continueBook?: boolean;
        clipOnly?: boolean;
        resume?: GapResume;
        offsetMs?: number;
      } = {},
    ) => {
      const original = statusRef.current;
      const status = alternate ?? original;
      if (!status?.units.some((u) => u.index === unitIndex && u.mediaId))
        return false;
      const request = ++playRequestRef.current;
      const intent = allowed
        ? chapterPlaybackIntent()
        : requestChapterPlayback();
      const isCurrentRequest = () => {
        const selected = statusRef.current?.run;
        return (
          request === playRequestRef.current &&
          intent === chapterPlaybackIntent() &&
          (allowed?.() ?? true) &&
          (batchId ||
            (resume
              ? selected?.projectId === status.run.projectId &&
                selected.chapterId === status.run.chapterId
              : selected?.id === original?.run.id))
        );
      };
      let plan: Awaited<ReturnType<typeof commands.chapterAudioPlayback>>;
      try {
        plan = await commands.chapterAudioPlayback(
          status.run.projectId,
          status.run.id,
          unitIndex,
          clipOnly,
        );
      } catch {
        if (isCurrentRequest() && !sessionRef.current) patch({ failed: true });
        return false;
      }
      if (!isCurrentRequest()) return false;
      const unitsByIndex = new Map(
        status.units.map((unit) => [unit.index, unit]),
      );
      const units: Unit[] = plan.entries.flatMap((entry) => {
        const unit = unitsByIndex.get(entry.unitIndex);
        return unit
          ? [
              {
                ...unit,
                mediaId: entry.mediaId,
                durationMs: entry.durationMs,
                pauseAfter: entry.pauseAfter,
              },
            ]
          : [];
      });
      const timeline = unitTimeline(units);
      const entry = timeline.find(
        ({ unit }) => unit.index === unitIndex && unit.pauseAfter == null,
      );
      const mediaId = entry?.unit.mediaId;
      if (!entry || !mediaId) {
        if (!sessionRef.current) patch({ failed: true });
        return false;
      }
      const duration = timelineTotal(timeline);
      let clock: ChapterPlayerState["clock"] = "chapter";
      if (clipOnly) clock = "clip";
      else if (!plan.chapterClock) clock = "range";
      stopOthersRef.current?.();
      const audio = ensureAudio();
      claimChapterPlayback(audio);
      const target = {
        projectId: status.run.projectId,
        chapterId: status.run.chapterId,
        chapterTitle: status.run.chapterTitle,
        mode: status.run.mode,
        runId: status.run.id,
      };
      sessionRef.current = {
        continueBook: continueBook && !clipOnly,
        mode: status.run.mode,
        follow,
        batchId,
        runId: status.run.id,
        projectId: status.run.projectId,
        chapterId: status.run.chapterId,
        target,
        timeline,
        duration,
        gapIndex: clipOnly ? null : plan.gapIndex,
        revision: plan.revision,
        resume,
      };
      entryRef.current = entry;
      setState({
        ...IDLE,
        active: true,
        batchId,
        time: entry.start + Math.min(offsetMs / 1000, entry.end - entry.start),
        duration,
        clock,
        unit: entry.unit,
        pauseAfter: entry.unit.pauseAfter,
        gapIndex: resume?.checkpoint.gapIndex ?? null,
        stoppedAfterIndex: resume?.checkpoint.stoppedAfterIndex,
        revision: plan.revision,
        fromIndex: units[0]?.index,
        toIndex: units[units.length - 1]?.index,
        target,
      });
      load(
        audio,
        mediaId,
        Math.min(offsetMs / 1000, entry.end - entry.start),
        true,
      );
      return true;
    },
    [ensureAudio, load, patch],
  );

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) return;
    if (!audio.paused) {
      requestChapterPlayback();
      audio.pause();
      return;
    }
    claimChapterPlayback(audio);
    stopOthersRef.current?.();
    playOrFail();
  }, [playOrFail]);

  const seek = useCallback(
    (target: number) => {
      const audio = audioRef.current;
      const session = sessionRef.current;
      if (!audio || !session || !Number.isFinite(target)) return;
      const clamped = Math.max(0, Math.min(target, session.duration));
      // 总时长位置对应最后一个单元末端，不能只更新界面而不移动媒体。
      const entry =
        timelineAt(session.timeline, clamped) ??
        session.timeline[session.timeline.length - 1];
      if (!entry || entry.unit.mediaId == null) return;
      const local = clamped - entry.start;
      const playing = !audio.paused;
      entryRef.current = entry;
      if (sourceIdRef.current === entry.unit.mediaId) {
        if (pendingSeekRef.current != null) pendingSeekRef.current = local;
        else audio.currentTime = local;
      } else {
        load(audio, entry.unit.mediaId, local, playing);
      }
      patch({
        time: clamped,
        unit: entry.unit,
        pauseAfter: entry.unit.pauseAfter,
      });
    },
    [load, patch],
  );

  const jump = (direction: "first" | "previous" | "next" | "last") => {
    const session = sessionRef.current;
    if (!session) return;
    const timeline = session.timeline.filter(
      (entry) => entry.unit.pauseAfter == null,
    );
    const currentIndex = timeline.findIndex(
      (entry) => entry.unit.index === entryRef.current?.unit.index,
    );
    const index =
      direction === "first"
        ? 0
        : direction === "last"
          ? timeline.length - 1
          : direction === "previous"
            ? currentIndex - 1
            : currentIndex + 1;
    const target = timeline[index];
    if (target) seek(target.start);
  };

  // 新快照只使已失效的媒体停止，不扩展或改写播放会话。
  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    if (
      !status ||
      status.run.projectId !== session.projectId ||
      status.run.chapterId !== session.chapterId
    )
      return;
    if (session.runId !== status?.run.id) {
      if (!options.monitor) stop();
      return;
    }
    const current = entryRef.current?.unit;
    if (current?.pauseAfter != null) return;
    if (
      !status.units.some(
        (unit) =>
          unit.index === current?.index && unit.mediaId === current.mediaId,
      )
    )
      stop();
  }, [status, stop, options.monitor]);

  // Browsing another chapter is not evidence that the playing run changed.
  // Query the original target independently; a failed read leaves playback intact.
  useEffect(() => {
    if (!options.monitor || !state.active || !state.target) return;
    const session = sessionRef.current;
    if (!session) return;
    let live = true;
    const validate = async () => {
      try {
        const snapshot = await commands.chapterAudioStatus(
          session.projectId,
          session.chapterId,
          null,
          session.runId,
          false,
        );
        if (!live || sessionRef.current !== session) return;
        if (!snapshot || snapshot.run.id !== session.runId) {
          stop();
          return;
        }
        const unit = entryRef.current?.unit;
        if (
          unit &&
          unit.pauseAfter == null &&
          !snapshot.units.some(
            (item) =>
              item.index === unit.index && item.mediaId === unit.mediaId,
          )
        )
          stop();
      } catch {
        // A failed read does not invalidate an already playing media source.
      }
    };
    const timer = window.setInterval(() => void validate(), 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [options.monitor, state.active, state.target, stop]);

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio) {
        playRequestRef.current++;
        sessionRef.current = null;
        audioRef.current = null;
        audio.pause();
        releaseChapterPlayback(audio);
        audio.removeAttribute("src");
        audio.load();
      }
    },
    [],
  );

  return { state, start, toggle, seek, stop, jump };
}

export type ChapterPlayerSession = ReturnType<typeof useChapterPlayer> & {
  playBatchChapter?: (
    index: number,
    status: StatusView,
    unitIndex: number,
    batchId: string,
    allowed: () => boolean,
  ) => Promise<boolean>;
  continuousControl?: {
    projectId: string;
    batchId: string;
    index: number;
    waiting: boolean;
    paused: boolean;
    toggle: () => void;
  };
};
