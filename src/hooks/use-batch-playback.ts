import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { commands } from "@/lib/bindings";
import { onListeningRequest } from "@/lib/listening-batches";
import { useListeningBatch } from "./use-listening-batch";
import {
  chapterPlaybackIntent,
  pauseChapterPlayback,
} from "@/lib/chapter-playback";
import type { ChapterPlayerSession } from "./use-chapter-player";

type Cursor = {
  projectId: string;
  batchId: string;
  index: number;
  intent: number;
  runId: string | null;
  paused: boolean;
  mediaFailed?: boolean;
  advancing: boolean;
};

export function useBatchPlayback(player: ChapterPlayerSession) {
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const current = useRef(cursor);
  const select = useCallback((next: Cursor | null) => {
    current.current = next;
    setCursor(next);
  }, []);
  const stopPlayer = player.stop;
  const follow = useCallback(
    (projectId: string, batchId: string, index = 0) => {
      pauseChapterPlayback();
      stopPlayer();
      select({
        projectId,
        batchId,
        index,
        paused: false,
        advancing: false,
        intent: chapterPlaybackIntent(),
        runId: null,
      });
    },
    [select, stopPlayer],
  );
  const pause = useCallback(() => {
    const c = current.current;
    if (!c) return;
    pauseChapterPlayback();
    select({ ...c, paused: true, intent: chapterPlaybackIntent() });
  }, [select]);
  const resume = () => {
    const c = current.current;
    if (!c?.paused) return;
    if (
      player.state.active &&
      player.state.batchId === c.batchId &&
      !player.state.playing
    )
      player.toggle();
    select({
      ...c,
      paused: false,
      mediaFailed: false,
      intent: chapterPlaybackIntent(),
    });
  };
  useEffect(() => {
    if (!isTauri()) return;
    return onListeningRequest(({ projectId, batchId }) =>
      follow(projectId, batchId),
    );
  }, [follow]);

  const finished = player.state.finishedBatchChapter;
  useEffect(() => {
    if (
      finished &&
      cursor?.runId === finished.runId &&
      cursor.batchId === finished.batchId
    ) {
      let live = true;
      void commands
        .bookAudioSettings(cursor.projectId, null)
        .then((settings) => {
          if (!live || current.current !== cursor) return;
          if (
            settings.preferences.playback === "chapter" ||
            chapterPlaybackIntent() !== finished.intent
          ) {
            select(null);
            return;
          }
          select({
            ...cursor,
            index: cursor.index + 1,
            advancing: true,
            intent: finished.intent,
            runId: null,
          });
        })
        .catch(() => {
          if (live && current.current === cursor) select(null);
        });
      return () => {
        live = false;
      };
    }
  }, [cursor, finished, select]);

  const start = useEffectEvent(player.start);
  const { batch } = useListeningBatch(cursor?.projectId, cursor?.batchId);
  const item = cursor && batch?.chapters[cursor.index];
  const previous =
    cursor?.advancing && batch ? batch.chapters[cursor.index - 1] : undefined;
  const unavailable =
    !!batch &&
    (!item ||
      item.stage === "failed" ||
      previous?.stage === "failed" ||
      (batch.status !== "running" &&
        !["completed", "reused"].includes(item.stage)));
  const readyRun =
    !previous || previous.stage === "completed" || previous.stage === "reused"
      ? item?.runId
      : null;
  const mode = batch?.mode;
  const chapter = item?.chapterId;
  useEffect(() => {
    if (!cursor || cursor.runId) return;
    if (unavailable || chapterPlaybackIntent() !== cursor.intent) {
      select(null);
      return;
    }
    if (cursor.paused || !readyRun || !chapter || !mode) return;

    // Batch stages and the first readable unit advance independently.
    const target = cursor;
    let live = true;
    let failedReads = 0;
    let timer: ReturnType<typeof setTimeout>;
    const allowed = () =>
      live &&
      current.current === target &&
      chapterPlaybackIntent() === target.intent;
    const stillWaiting = () => {
      if (allowed()) return true;
      if (live && current.current === target) select(null);
      return false;
    };
    const check = async () => {
      if (!stillWaiting()) return;
      try {
        const status = await commands.chapterAudioStatus(
          target.projectId,
          chapter,
          mode,
          readyRun,
          true,
        );
        if (!stillWaiting()) return;
        if (
          !status ||
          status.run.id !== readyRun ||
          status.run.projectId !== target.projectId ||
          status.run.chapterId !== chapter ||
          status.run.mode !== mode
        )
          throw new Error("Unavailable listening target");
        const first = status.units.find((u) => u.status !== "empty");
        if (first?.mediaId) {
          const played = await start(first.index, status, {
            batchId: target.batchId,
            follow: true,
            allowed,
          });
          if (live && current.current === target) {
            select(
              played || allowed()
                ? {
                    ...target,
                    runId: readyRun,
                    intent: chapterPlaybackIntent(),
                  }
                : null,
            );
          }
          return;
        }
        if (status.run.status === "succeeded")
          throw new Error("Missing first clip");
        failedReads = 0;
      } catch {
        // Retry one transient read, then let the user retry without resubmitting production.
        if (!stillWaiting()) return;
        if (++failedReads >= 2) {
          select({ ...target, paused: true, mediaFailed: true });
          return;
        }
      }
      if (live) timer = setTimeout(() => void check(), 500);
    };
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cursor, chapter, mode, readyRun, unavailable, select]);

  // Manual playback from another surface supersedes this batch.
  useEffect(() => {
    if (
      cursor?.runId &&
      player.state.active &&
      player.state.batchId !== cursor.batchId
    )
      select(null);
    if (
      cursor?.runId &&
      !player.state.active &&
      player.state.gapIndex == null &&
      !player.state.finishedBatchChapter &&
      !(player.state.failed && player.state.batchId === cursor.batchId)
    )
      select(null);
  }, [
    cursor,
    player.state.active,
    player.state.batchId,
    player.state.failed,
    player.state.finishedBatchChapter,
    player.state.gapIndex,
    select,
  ]);
  const playChapter: NonNullable<
    ChapterPlayerSession["playBatchChapter"]
  > = async (index, status, unitIndex, batchId, allowed, choice) => {
    const played = await player.start(unitIndex, status, {
      batchId,
      follow: true,
      allowed,
      choice,
    });
    if (played && !choice.aborted)
      select({
        projectId: status.run.projectId,
        batchId,
        index,
        runId: status.run.id,
        paused: false,
        advancing: false,
        intent: chapterPlaybackIntent(),
      });
    return played;
  };
  const stop = useCallback(() => {
    select(null);
    stopPlayer();
  }, [select, stopPlayer]);
  return { cursor, follow, pause, resume, stop, playChapter };
}
