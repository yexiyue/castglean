import { useEffect } from "react";
import { commands } from "@/lib/bindings";
import { chapterPlaybackIntent } from "@/lib/chapter-playback";
import type { ChapterPlayerSession } from "./use-chapter-player";

/** Poll the playing run even when the reader is browsing a different chapter. */
export function useBufferedPlayback(
  { state, start, stop }: ChapterPlayerSession,
  batch: {
    batchId: string;
    paused: boolean;
    intent: number;
    handoff?: boolean;
  } | null,
) {
  const {
    target,
    gapIndex,
    bufferIntent,
    batchId,
    continueBook,
    listeningEntry,
  } = state;
  const suspended =
    !!batch?.handoff ||
    (!!batchId && (!batch || batch.batchId !== batchId || batch.paused));
  const expected =
    batchId && batch && bufferIntent != null
      ? Math.max(batch.intent, bufferIntent)
      : bufferIntent;
  useEffect(() => {
    if (!target || gapIndex == null || expected == null || suspended) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function attempt() {
      if (!target || gapIndex == null || !live) return;
      if (chapterPlaybackIntent() !== expected) {
        stop();
        return;
      }
      try {
        const status = await commands.chapterAudioStatus(
          target.projectId,
          target.chapterId,
          null,
          target.runId,
          false,
        );
        if (!live) return;
        if (chapterPlaybackIntent() !== expected) {
          stop();
          return;
        }
        if (
          !status ||
          ["cancelled", "cancelling", "failed", "interrupted"].includes(
            status.run.status,
          )
        ) {
          // A priority change can temporarily yield this run to a different
          // chapter. Keep the exact gap only while this same run is retained.
          if (
            batchId &&
            status &&
            ["cancelled", "cancelling"].includes(status.run.status)
          ) {
            const plan = await commands.listeningBatchStatus(
              target.projectId,
              batchId,
            );
            if (!live || chapterPlaybackIntent() !== expected) return;
            if (
              plan?.status === "running" &&
              plan.chapters.some(
                (item) =>
                  item.chapterId === target.chapterId &&
                  item.runId === target.runId &&
                  item.stage !== "failed",
              )
            ) {
              timer = setTimeout(() => void attempt(), 750);
              return;
            }
          }
          stop();
          return;
        }
        const next = status.units.find(
          (unit) => unit.index >= gapIndex && unit.status !== "empty",
        );
        if (next?.mediaId) {
          const started = await start(next.index, status, {
            follow: true,
            afterGap: true,
            listeningEntry,
            continueBook,
            batchId,
            allowed: () => live && chapterPlaybackIntent() === expected,
          });
          if (started) return;
        } else if (status.run.status === "succeeded") {
          stop();
          return;
        }
      } catch {
        if (live) stop();
        return;
      }
      if (live) timer = setTimeout(() => void attempt(), 750);
    }
    void attempt();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [
    target,
    gapIndex,
    expected,
    suspended,
    batchId,
    continueBook,
    listeningEntry,
    start,
    stop,
  ]);
}
