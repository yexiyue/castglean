import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { commands, events } from "@/lib/bindings";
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
    select({ ...c, paused: false, intent: chapterPlaybackIntent() });
  };
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    const sub = events.listeningBatchRequested.listen(({ payload }) => {
      if (live) follow(payload.projectId, payload.batchId);
    });
    return () => {
      live = false;
      void sub.then(
        (f) => f(),
        () => {},
      );
    };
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
  useEffect(() => {
    if (!cursor || cursor.runId || cursor.paused) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const allowed = () =>
      live &&
      current.current === cursor &&
      chapterPlaybackIntent() === cursor.intent;
    async function check() {
      if (!cursor || !live) return;
      if (!allowed()) {
        if (current.current === cursor) select(null);
        return;
      }
      try {
        const batch = await commands.listeningBatchStatus(
          cursor.projectId,
          cursor.batchId,
        );
        if (!allowed()) {
          if (live && current.current === cursor) select(null);
          return;
        }
        const previous = cursor.advancing
          ? batch?.chapters[cursor.index - 1]
          : null;
        const item = batch?.chapters[cursor.index];
        if (
          !batch ||
          !item ||
          item.stage === "failed" ||
          previous?.stage === "failed" ||
          ((batch.status === "stopped" || batch.status === "interrupted") &&
            !["completed", "reused"].includes(item.stage))
        ) {
          select(null);
          return;
        }
        // The last unit can finish playing while the producer is still committing the chapter.
        if (
          item.runId &&
          (!previous ||
            previous.stage === "completed" ||
            previous.stage === "reused")
        ) {
          const status = await commands.chapterAudioStatus(
            batch.projectId,
            item.chapterId,
            batch.mode,
            item.runId,
            false,
          );
          const first = status?.units.find((u) => u.status !== "empty");
          if (allowed() && status && first?.mediaId) {
            const played = await start(first.index, status, {
              batchId: batch.id,
              follow: true,
              allowed,
            });
            if (live && current.current === cursor) {
              select(
                played || allowed()
                  ? {
                      ...cursor,
                      runId: item.runId,
                      intent: chapterPlaybackIntent(),
                    }
                  : null,
              );
            }
            return;
          }
        }
      } catch {
        /* A transient status read can be retried while the listening intent is current. */
      }
      if (live) timer = setTimeout(() => void check(), 500);
    }
    void check();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cursor, select]);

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
