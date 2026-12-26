import { useEffect, useEffectEvent, useRef, useSyncExternalStore } from "react";
import { commands } from "@/lib/bindings";
import { pauseChapterPlayback } from "@/lib/chapter-playback";
import { suspendPreparation } from "@/lib/listening-ahead";
import {
  checkSleepDeadline,
  connectSleepTimer,
  sleepTimerSnapshot,
  subscribeSleepTimer,
} from "@/lib/sleep-timer";
import type { ChapterPlayerSession } from "./use-chapter-player";

async function stopBookGeneration(projectId: string) {
  suspendPreparation(projectId);
  // The playing chapter may be complete while a different chapter is being prepared.
  const [batchRead, runRead] = await Promise.allSettled([
    commands.listeningBatchStatus(projectId, null),
    commands.chapterAudioActive(projectId),
  ]);
  const batch = batchRead.status === "fulfilled" ? batchRead.value : null;
  const run = runRead.status === "fulfilled" ? runRead.value : null;
  const running = batch?.projectId === projectId && batch.status === "running";
  const stops: Promise<unknown>[] = [];
  if (running) stops.push(commands.listeningBatchStop(projectId, batch.id));
  if (
    run?.projectId === projectId &&
    (run.status === "queued" || run.status === "running") &&
    !(running && batch.chapters.some((item) => item.runId === run.id))
  ) {
    stops.push(commands.chapterAudioCancel(run.id));
  }
  await Promise.all(stops);
  if (batchRead.status === "rejected") throw batchRead.reason;
  if (runRead.status === "rejected") throw runRead.reason;
}

export async function pauseForSleep(
  player: ChapterPlayerSession,
  stopGeneration: boolean,
  lastBook?: string,
) {
  const control = player.continuousControl;
  const projectId =
    player.state.target?.projectId ?? control?.projectId ?? lastBook;
  // Abort a pending muted candidate even when the old media was already paused.
  player.beginChapterChoice().abort();
  // Batch pause also invalidates playback intent and retains the waiting cursor.
  if (control && !control.paused) control.toggle();
  else pauseChapterPlayback();
  if (stopGeneration && projectId) await stopBookGeneration(projectId);
}

export function useSleepTimer(player: ChapterPlayerSession) {
  const { timer } = useSyncExternalStore(
    subscribeSleepTimer,
    sleepTimerSnapshot,
  );
  const lastBook = useRef<string | undefined>(undefined);
  const project =
    player.state.target?.projectId ?? player.continuousControl?.projectId;
  useEffect(() => {
    if (!timer || project) lastBook.current = project;
  }, [project, timer]);
  const expire = useEffectEvent((stopGeneration: boolean) =>
    pauseForSleep(player, stopGeneration, lastBook.current),
  );
  useEffect(() => {
    const disconnect = connectSleepTimer(expire);
    window.addEventListener("focus", checkSleepDeadline);
    document.addEventListener("visibilitychange", checkSleepDeadline);
    return () => {
      disconnect();
      window.removeEventListener("focus", checkSleepDeadline);
      document.removeEventListener("visibilitychange", checkSleepDeadline);
    };
  }, []);
}
