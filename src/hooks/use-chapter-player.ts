import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  type ChapterAudioStatusView_Serialize as StatusView,
} from "@/lib/bindings";
import {
  bookmarkOffset,
  chapterPlaybackIntent,
  claimChapterPlayback,
  extendPlaybackTimeline,
  prepareChapterPlayback,
  releaseChapterPlayback,
  requestChapterPlayback,
  resolvePlaybackStart,
  type TimelineEntry,
  timelineAt,
  timelineTotal,
  type PlaybackUnit as Unit,
} from "@/lib/chapter-playback";
import { CloneListening, type ClonePlaybackEvent } from "@/lib/clone-listening";
import {
  listenPlaybackBlocked,
  onListenPlaybackBlock,
} from "@/lib/listen-playback";
import {
  interruptedByPause,
  playbackSource,
  reportPlaybackError,
} from "@/lib/media-playback";
import { sleepAtChapterEnd } from "@/lib/sleep-timer";
import {
  captureAnalyticsEvent,
  type ListeningContext,
  sampleListeningTime,
} from "@/lib/telemetry";
import { finishListening } from "./use-listening-bookmark";

const PROTOCOL = "chapter-audio";

export interface ChapterPlayerState {
  /** 播放会话存在；false 表示空闲（无 audio 源）。 */
  active: boolean;
  playing: boolean;
  bufferIntent?: number;
  listeningEntry?: ListeningContext["entry"];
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

function confirmPlayback(session: Session) {
  if (!session.listening || session.listeningStarted) return;
  session.listeningStarted = true;
  captureAnalyticsEvent("listening_started", session.listening);
}

function reportPlaybackFailure(
  listening: ListeningContext | undefined,
  reason: "media" | "plan",
) {
  if (listening)
    captureAnalyticsEvent("listening_playback_failed", {
      ...listening,
      reason,
    });
}

interface Session {
  listening?: ListeningContext;
  listeningStarted: boolean;
  cloneListening?: CloneListening;
  continueBook: boolean;
  batchId?: string;
  follow: boolean;
  target: NonNullable<ChapterPlayerState["target"]>;
  /** 只允许自动跟播在原队列末尾接入同版、连续可读的新单元。 */
  timeline: TimelineEntry<Unit>[];
  duration: number;
  gapIndex: number | null;
  revision: number;
  runRevision: number;
  extending?: boolean;
  resume?: GapResume;
}

type PlaybackRetry =
  | { kind: "plan"; prepare: () => Promise<boolean> }
  | {
      kind: "media";
      session: Session;
      entry: TimelineEntry<Unit>;
      offset: number;
    };

interface GapResume {
  checkpoint: ChapterPlayerState;
  onStarted: () => void;
}

function discardAudio(audio: HTMLAudioElement) {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
}

/** Confirm playback on the same element that will take over the session. */
function startMuted(
  audio: HTMLAudioElement,
  mediaId: string,
  signal: AbortSignal,
) {
  return new Promise<{ started: boolean; error?: unknown }>((resolve) => {
    const finish = (started: boolean, error?: unknown) => {
      signal.removeEventListener("abort", cancel);
      audio.removeEventListener("error", onError);
      resolve({ started, error });
    };
    const cancel = () => finish(false);
    const onError = () => finish(false, audio.error);
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel);
    audio.addEventListener("error", onError);
    try {
      audio.muted = true;
      audio.src = playbackSource(convertFileSrc(mediaId, PROTOCOL));
      audio.load();
      audio.play().then(
        () => finish(true),
        (error) => finish(false, error),
      );
    } catch (error) {
      finish(false, error);
    }
  });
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
  const choiceRef = useRef<{
    controller: AbortController;
    intent: number;
    wasPlaying: boolean;
  } | null>(null);
  const beginChapterChoice = useCallback(() => {
    choiceRef.current?.controller.abort();
    const controller = new AbortController();
    choiceRef.current = {
      controller,
      intent: chapterPlaybackIntent(),
      wasPlaying: audioRef.current?.paused === false,
    };
    return controller;
  }, []);
  const retryRef = useRef<PlaybackRetry | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const bufferedListeningRef = useRef<CloneListening | undefined>(undefined);
  const entryRef = useRef<TimelineEntry<Unit> | null>(null);
  const cancelPausedChoice = useCallback(() => {
    const choice = choiceRef.current;
    const media = audioRef.current;
    if (!choice) return;
    const paused =
      choice.wasPlaying && sessionRef.current && media?.paused && !media.ended;
    if (paused || choice.intent !== chapterPlaybackIntent())
      choice.controller.abort();
  }, []);
  /** 当前源对应的媒体身份；跨单元定位时据此判断是否需要换源。 */
  const sourceIdRef = useRef<string | null>(null);
  /** 换源后的定位值，loadedmetadata 就绪时应用。 */
  const pendingSeekRef = useRef<number | null>(null);
  const stopOthersRef = useRef(options.stopOthers);
  stopOthersRef.current = options.stopOthers;

  const patch = useCallback((next: Partial<ChapterPlayerState>) => {
    setState((current) => ({ ...current, ...next }));
  }, []);

  const observeClone = useCallback((event: ClonePlaybackEvent) => {
    const audio = audioRef.current;
    const unit = entryRef.current?.unit;
    if (audio)
      sessionRef.current?.cloneListening?.observe(
        event,
        audio,
        unit &&
          pendingSeekRef.current === null &&
          unit.mediaId === sourceIdRef.current
          ? unit
          : null,
      );
  }, []);

  const reportTime = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    const entry = entryRef.current;
    if (!audio || !session || !entry || pendingSeekRef.current !== null) return;
    observeClone("progress");
    if (session.listeningStarted && !audio.paused && !audio.seeking)
      sampleListeningTime(
        entry.unit.pauseAfter == null ? entry : null,
        audio.currentTime,
      );
    const time = Math.min(entry.end, entry.start + audio.currentTime);
    const { unit } = entry;
    setState((current) => ({
      ...current,
      time,
      offsetMs: bookmarkOffset(entry, time - entry.start),
      unit,
      pauseAfter: unit.pauseAfter,
    }));
  }, [observeClone]);

  const releaseMedia = useCallback(() => {
    observeClone("finish");
    bufferedListeningRef.current = undefined;
    retryRef.current = null;
    playRequestRef.current++;
    sessionRef.current = null;
    entryRef.current = null;
    pendingSeekRef.current = null;
    sourceIdRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      releaseChapterPlayback(audio);
      discardAudio(audio);
    }
  }, [observeClone]);

  const stop = useCallback(() => {
    choiceRef.current?.controller.abort();
    releaseMedia();
    setState(IDLE);
  }, [releaseMedia]);

  useEffect(() => onListenPlaybackBlock(stop), [stop]);
  const failPlayback = useCallback(
    (error: unknown) => {
      const session = sessionRef.current;
      const entry = entryRef.current;
      if (!session || !entry) return;
      reportPlaybackError(error, audioRef.current);
      reportPlaybackFailure(session.listening, "media");
      const checkpoint = session.resume?.checkpoint;
      const offset = Math.max(
        0,
        Math.min(
          pendingSeekRef.current ?? audioRef.current?.currentTime ?? 0,
          entry.end - entry.start,
        ),
      );
      releaseMedia();
      if (checkpoint) {
        setState({ ...checkpoint, failed: true });
        return;
      }
      retryRef.current = { kind: "media", session, entry, offset };
      setState((current) => ({
        ...current,
        active: false,
        playing: false,
        failed: true,
        time: entry.start + offset,
        offsetMs: bookmarkOffset(entry, offset),
      }));
    },
    [releaseMedia],
  );

  const playOrFail = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) return;
    if (listenPlaybackBlocked()) return;
    const request = ++playRequestRef.current;
    patch({ failed: false });
    audio.play().then(
      () => {
        if (
          request !== playRequestRef.current ||
          sessionRef.current !== session
        )
          return;
        confirmPlayback(session);
        observeClone("confirmed");
        if (!session.resume) return;
        const { onStarted } = session.resume;
        session.resume = undefined;
        onStarted();
        patch({ gapIndex: null, stoppedAfterIndex: undefined });
      },
      (error) => {
        if (
          request === playRequestRef.current &&
          !interruptedByPause(audio, error)
        )
          failPlayback(error);
      },
    );
  }, [failPlayback, observeClone, patch]);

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
        audio.src = playbackSource(convertFileSrc(mediaId, PROTOCOL));
        audio.load();
        if (playing) playOrFail();
      } catch (error) {
        failPlayback(error);
      }
    },
    [failPlayback, playOrFail],
  );

  const advance = useCallback(() => {
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) return;
    observeClone("finish");
    const current = entryRef.current;
    // 已接入的后续片段直接推进，真正到达未就绪边界时才进入缓冲。
    const next = current
      ? session.timeline[session.timeline.indexOf(current) + 1]
      : session.timeline[0];
    if (!next || next.unit.mediaId == null) {
      releaseMedia();
      setState(IDLE);
      if (session.gapIndex != null && current) {
        bufferedListeningRef.current = session.cloneListening;
        if (session.listening && session.listeningStarted)
          captureAnalyticsEvent("listening_buffering", session.listening);
        patch({
          batchId: session.batchId,
          continueBook: session.continueBook,
          listeningEntry: session.listening?.entry,
          bufferIntent: session.follow ? chapterPlaybackIntent() : undefined,
          gapIndex: session.gapIndex,
          stoppedAfterIndex: current.unit.index,
          unit: current.unit,
          target: session.target,
          revision: session.revision,
        });
      } else if (current) {
        if (session.listening && session.listeningStarted)
          captureAnalyticsEvent("listening_finished", session.listening);
        // An explicit recording can finish without advancing the book or its bookmark.
        if (!session.batchId && !session.continueBook) return;
        finishListening(session.target);
        if (sleepAtChapterEnd()) return;
        const intent = chapterPlaybackIntent();
        const target = session.target;
        if (session.batchId) {
          patch({
            target,
            finishedBatchChapter: {
              batchId: session.batchId,
              runId: target.runId,
              intent,
            },
          });
        } else {
          patch({
            target,
            finishedChapter: { target, mode: target.mode, intent },
          });
        }
      }
      return;
    }
    entryRef.current = next;
    setState((current) => ({
      ...current,
      time: next.start,
      offsetMs: bookmarkOffset(next, 0),
      unit: next.unit,
      pauseAfter: next.unit.pauseAfter,
    }));
    load(audio, next.unit.mediaId, 0, true);
  }, [load, observeClone, releaseMedia, patch]);

  const attachAudio = useCallback(
    (element: HTMLAudioElement) => {
      element.preload = "auto";
      const on = (type: string, handle: () => void) => {
        element.addEventListener(type, () => {
          if (audioRef.current === element) handle();
        });
      };
      on("timeupdate", reportTime);
      on("play", () => {
        if (sessionRef.current) patch({ playing: true });
      });
      const resetClock = () => sampleListeningTime(null, 0);
      on("waiting", () => {
        resetClock();
        observeClone("waiting");
      });
      on("seeking", () => {
        resetClock();
        observeClone("seeking");
      });
      on("playing", () => observeClone("playing"));
      on("seeked", () => observeClone("progress"));
      on("ratechange", () => observeClone("progress"));
      on("volumechange", () => observeClone("progress"));
      on("pause", () => {
        observeClone("finish");
        resetClock();
        cancelPausedChoice();
        if (sessionRef.current) patch({ playing: false });
      });
      on("ended", advance);
      on("error", () => {
        if (sessionRef.current) failPlayback(element.error);
      });
      on("loadedmetadata", () => {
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
    },
    [
      advance,
      cancelPausedChoice,
      failPlayback,
      observeClone,
      patch,
      reportTime,
    ],
  );

  const ensureAudio = useCallback(
    () => audioRef.current ?? attachAudio(new Audio()),
    [attachAudio],
  );

  /** 从已完成单元起播，或仅试听该单元。 */
  const start = useCallback(
    async function prepare(
      unitIndex: number,
      alternate?: typeof statusRef.current,
      {
        follow = false,
        continueBook = false,
        listeningEntry,
        clipOnly = false,
        afterGap = false,
        resume,
        offsetMs = 0,
        pausedAt,
        batchId,
        allowed,
        choice,
      }: {
        batchId?: string;
        allowed?: () => boolean;
        choice?: AbortSignal;
        follow?: boolean;
        continueBook?: boolean;
        listeningEntry?: ListeningContext["entry"];
        clipOnly?: boolean;
        afterGap?: boolean;
        resume?: GapResume;
        offsetMs?: number;
        pausedAt?: number;
      } = {},
    ): Promise<boolean> {
      if (listenPlaybackBlocked()) return false;
      const original = statusRef.current;
      const status = alternate ?? original;
      if (!status?.units.some((u) => u.index === unitIndex && u.mediaId))
        return false;
      if (!allowed && !choice) choiceRef.current?.controller.abort();
      // Natural unit transitions only supersede play() on the active element.
      const request = choice ? null : ++playRequestRef.current;
      const intent = allowed
        ? chapterPlaybackIntent()
        : requestChapterPlayback();
      const isCurrentRequest = () => {
        if (listenPlaybackBlocked()) return false;
        if (choice) cancelPausedChoice();
        if (choice ? choice.aborted : request !== playRequestRef.current)
          return false;
        if (intent !== chapterPlaybackIntent() || (allowed && !allowed()))
          return false;
        // Explicitly guarded background playback follows its own run while the reader browses.
        if ((alternate && allowed) || batchId) return true;
        const selected = statusRef.current?.run;
        if (resume)
          return (
            selected?.projectId === status.run.projectId &&
            selected.chapterId === status.run.chapterId
          );
        return selected?.id === original?.run.id;
      };
      const target = {
        projectId: status.run.projectId,
        chapterId: status.run.chapterId,
        chapterTitle: status.run.chapterTitle,
        mode: status.run.mode,
        runId: status.run.id,
      };
      const listening =
        !clipOnly && (batchId || continueBook || listeningEntry)
          ? {
              mode: target.mode,
              batch: !!batchId,
              ...(listeningEntry && { entry: listeningEntry }),
            }
          : undefined;
      function failedPlan() {
        if (!isCurrentRequest()) return;
        reportPlaybackFailure(listening, "plan");
        // A queue error belongs to its button even when the old session is at a gap.
        if (choice || sessionRef.current) return;
        if (resume) {
          setState({ ...resume.checkpoint, failed: true });
          return;
        }
        retryRef.current = {
          kind: "plan",
          prepare: () =>
            prepare(unitIndex, status, {
              clipOnly,
              afterGap,
              follow,
              continueBook,
              listeningEntry,
              offsetMs,
              pausedAt,
              batchId,
            }),
        };
        setState({ ...IDLE, failed: true, target, batchId });
      }
      return prepareChapterPlayback(async () => {
        if (!isCurrentRequest()) return false;
        let plan: Awaited<ReturnType<typeof commands.chapterAudioPlayback>>;
        try {
          plan = await commands.chapterAudioPlayback(
            status.run.projectId,
            status.run.id,
            unitIndex,
            clipOnly,
          );
        } catch {
          failedPlan();
          return false;
        }
        if (!isCurrentRequest()) return false;
        const position = resolvePlaybackStart(status.units, plan, {
          unitIndex,
          offsetMs,
          pausedAt,
        });
        if (!position) {
          failedPlan();
          return false;
        }
        const { timeline, entry, mediaId, local, duration } = position;
        let clock: ChapterPlayerState["clock"] = "chapter";
        if (clipOnly) clock = "clip";
        else if (!plan.chapterClock) clock = "range";
        const candidate = choice ? new Audio() : null;
        const wasMuted = candidate?.muted ?? false;
        if (candidate && choice) {
          const { started, error } = await startMuted(
            candidate,
            mediaId,
            choice,
          );
          if (
            !started ||
            !isCurrentRequest() ||
            candidate.paused ||
            candidate.ended ||
            candidate.error
          ) {
            if (isCurrentRequest()) {
              if (!started || candidate.error)
                reportPlaybackError(error ?? candidate.error, candidate);
              reportPlaybackFailure(listening, "media");
            }
            discardAudio(candidate);
            return false;
          }
        }
        if (candidate && local > 0) {
          try {
            candidate.currentTime = local;
          } catch (error) {
            reportPlaybackError(error, candidate);
            reportPlaybackFailure(listening, "media");
            discardAudio(candidate);
            return false;
          }
        }
        observeClone("finish");
        const previous = audioRef.current;
        const audio = candidate ? attachAudio(candidate) : ensureAudio();
        if (candidate && previous) {
          playRequestRef.current++;
          releaseChapterPlayback(previous);
          discardAudio(previous);
        }
        stopOthersRef.current?.();
        claimChapterPlayback(audio, target.runId);
        retryRef.current = null;
        const buffered = bufferedListeningRef.current;
        bufferedListeningRef.current = undefined;
        sessionRef.current = {
          listening,
          listeningStarted: afterGap && !!listening,
          cloneListening:
            listening && plan.runId === target.runId
              ? afterGap && buffered?.runId === target.runId
                ? buffered
                : new CloneListening(target.runId)
              : undefined,
          continueBook: continueBook && !clipOnly,
          follow,
          batchId,
          target,
          timeline,
          duration,
          gapIndex: clipOnly ? null : plan.gapIndex,
          revision: plan.revision,
          runRevision: status.run.revision,
          resume,
        };
        entryRef.current = entry;
        setState({
          ...IDLE,
          active: true,
          playing: !!candidate,
          continueBook: continueBook && !clipOnly,
          batchId,
          time: entry.start + local,
          offsetMs: bookmarkOffset(entry, local),
          duration,
          clock,
          unit: entry.unit,
          pauseAfter: entry.unit.pauseAfter,
          gapIndex: resume?.checkpoint.gapIndex ?? null,
          stoppedAfterIndex: resume?.checkpoint.stoppedAfterIndex,
          revision: plan.revision,
          target,
        });
        if (candidate) {
          pendingSeekRef.current = null;
          sourceIdRef.current = mediaId;
          candidate.muted = wasMuted;
          confirmPlayback(sessionRef.current);
          observeClone("confirmed");
        } else {
          load(audio, mediaId, local, pausedAt === undefined);
        }
        return true;
      });
    },
    [attachAudio, cancelPausedChoice, ensureAudio, load, observeClone],
  );

  const retry = useCallback(() => {
    choiceRef.current?.controller.abort();
    const failed = retryRef.current;
    if (!failed) return;
    if (failed.kind === "plan") return failed.prepare();
    const { session, entry, offset } = failed;
    if (!entry.unit.mediaId) return;
    const audio = ensureAudio();
    stopOthersRef.current?.();
    claimChapterPlayback(audio, session.target.runId);
    retryRef.current = null;
    sessionRef.current = session;
    entryRef.current = entry;
    patch({ active: true, failed: false });
    load(audio, entry.unit.mediaId, offset, true);
  }, [ensureAudio, load, patch]);

  const toggle = useCallback(() => {
    choiceRef.current?.controller.abort();
    const audio = audioRef.current;
    const session = sessionRef.current;
    if (!audio || !session) return;
    if (!audio.paused) {
      requestChapterPlayback();
      audio.pause();
      return;
    }
    claimChapterPlayback(audio, session.target.runId);
    stopOthersRef.current?.();
    playOrFail();
  }, [playOrFail]);

  const seek = useCallback(
    (target: number) => {
      choiceRef.current?.controller.abort();
      const audio = audioRef.current;
      const failed = retryRef.current;
      const frozen = failed?.kind === "media" ? failed : undefined;
      const session = sessionRef.current ?? frozen?.session;
      if (!audio || !session || !Number.isFinite(target)) return;
      const clamped = Math.max(0, Math.min(target, session.duration));
      // 总时长位置对应最后一个单元末端，不能只更新界面而不移动媒体。
      const entry =
        timelineAt(session.timeline, clamped) ??
        session.timeline[session.timeline.length - 1];
      if (!entry || entry.unit.mediaId == null) return;
      const local = clamped - entry.start;
      if (frozen) {
        retryRef.current = { ...frozen, entry, offset: local };
        patch({
          unit: entry.unit,
          pauseAfter: entry.unit.pauseAfter,
          time: clamped,
          offsetMs: bookmarkOffset(entry, local),
        });
        return;
      }
      const playing = !audio.paused;
      const sameSource = sourceIdRef.current === entry.unit.mediaId;
      observeClone(sameSource ? "beforeSeek" : "finish");
      entryRef.current = entry;
      if (sameSource) {
        if (pendingSeekRef.current != null) pendingSeekRef.current = local;
        else audio.currentTime = local;
      } else {
        load(audio, entry.unit.mediaId, local, playing);
      }
      patch({
        time: clamped,
        offsetMs: bookmarkOffset(entry, local),
        unit: entry.unit,
        pauseAfter: entry.unit.pauseAfter,
      });
    },
    [load, observeClone, patch],
  );

  const syncMedia = useCallback(
    async (session: Session, snapshot: StatusView) => {
      const { run, units, arrangement } = snapshot;
      const { target } = session;
      if (
        sessionRef.current !== session ||
        run.id !== target.runId ||
        run.projectId !== target.projectId ||
        run.chapterId !== target.chapterId ||
        run.mode !== target.mode ||
        run.revision < session.runRevision
      )
        return;
      session.runRevision = run.revision;
      const current = entryRef.current?.unit;
      if (
        current &&
        current.pauseAfter == null &&
        !units.some(
          (unit) =>
            unit.index === current.index && unit.mediaId === current.mediaId,
        )
      ) {
        stop();
        return;
      }
      const gap = session.gapIndex;
      if (
        !session.follow ||
        session.extending ||
        gap == null ||
        session.revision !== arrangement.revision ||
        !units.find((unit) => unit.index === gap)?.mediaId
      )
        return;
      session.extending = true;
      try {
        const plan = await commands.chapterAudioPlayback(
          target.projectId,
          target.runId,
          session.timeline[0].unit.index,
          false,
        );
        if (
          sessionRef.current !== session ||
          plan.runId !== target.runId ||
          plan.revision !== session.revision
        )
          return;
        const timeline = extendPlaybackTimeline(session.timeline, units, plan);
        if (!timeline) return;
        session.timeline = timeline;
        session.gapIndex = plan.gapIndex;
        session.duration = timelineTotal(timeline);
        patch({ duration: session.duration });
      } catch {
        // Keep the readable prefix. The next media snapshot retries a failed expansion.
      } finally {
        session.extending = false;
      }
    },
    [patch, stop],
  );

  useEffect(() => {
    const session = sessionRef.current;
    if (
      !session ||
      !status ||
      status.run.projectId !== session.target.projectId ||
      status.run.chapterId !== session.target.chapterId
    )
      return;
    if (session.target.runId !== status.run.id) {
      if (!options.monitor) stop();
      return;
    }
    void syncMedia(session, status);
  }, [status, stop, options.monitor, syncMedia]);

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
          session.target.projectId,
          session.target.chapterId,
          null,
          session.target.runId,
          false,
        );
        if (!live || sessionRef.current !== session) return;
        if (!snapshot || snapshot.run.id !== session.target.runId) {
          stop();
          return;
        }
        await syncMedia(session, snapshot);
      } catch {
        // A failed read does not invalidate an already playing media source.
      }
    };
    const timer = window.setInterval(() => void validate(), 2000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [options.monitor, state.active, state.target, stop, syncMedia]);

  useEffect(() => {
    // A brief disconnect may begin and end between media callbacks.
    const offline = () => sessionRef.current?.cloneListening?.interrupt();
    window.addEventListener("offline", offline);
    return () => {
      window.removeEventListener("offline", offline);
      choiceRef.current?.controller.abort();
      releaseMedia();
      audioRef.current = null;
    };
  }, [releaseMedia]);

  return { state, start, toggle, seek, stop, retry, beginChapterChoice };
}

export type ChapterPlayerSession = ReturnType<typeof useChapterPlayer> & {
  followPrepared?: (
    projectId: string,
    batchId: string,
    index: number,
    chapterId: string,
  ) => void;
  playBatchChapter?: (
    index: number,
    status: StatusView,
    unitIndex: number,
    batchId: string,
    allowed: () => boolean,
    choice: AbortSignal,
  ) => Promise<boolean>;
  continuousControl?: {
    projectId: string;
    batchId: string;
    index: number;
    waiting: boolean;
    mediaFailed?: boolean;
    paused: boolean;
    toggle: () => void;
  };
};
