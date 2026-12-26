import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { commands, type ListeningBookmark } from "@/lib/bindings";
import type { ChapterPlayerState } from "./use-chapter-player";

/** Serialize writes so an older position cannot replace a newer one. */
let writes = Promise.resolve();
export function writePosition(operation: () => Promise<unknown>) {
  const next = writes.then(operation);
  writes = next.then(
    () => {},
    () => {},
  );
  return next;
}

export function finishListening({
  projectId,
  chapterId,
}: NonNullable<ChapterPlayerState["target"]>) {
  if (!isTauri()) return;
  void writePosition(() =>
    commands.listeningChange(projectId, { kind: "finish", chapterId }),
  )
    .then(() => {
      window.dispatchEvent(
        new CustomEvent("listening-history", { detail: projectId }),
      );
    })
    .catch(() => {
      /* The most recent playable bookmark still exists. */
    });
}

function persist(bookmark: ListeningBookmark) {
  return writePosition(() => commands.saveListeningBookmark(bookmark));
}

export function useListeningBookmark(state: ChapterPlayerState) {
  const last = useRef("");
  useEffect(() => {
    const { target, unit, offsetMs } = state;
    if (
      !isTauri() ||
      !target ||
      !unit ||
      state.clock === "clip" ||
      state.failed ||
      offsetMs == null
    )
      return;
    const key = JSON.stringify([
      target.runId,
      unit.index,
      Math.floor(offsetMs / 2000),
      state.playing,
    ]);
    if (key === last.current) return;
    last.current = key;
    void persist({
      projectId: target.projectId,
      chapterId: target.chapterId,
      chapterTitle: target.chapterTitle,
      runId: target.runId,
      unitIndex: unit.index,
      offsetMs,
    }).catch(() => {
      if (last.current === key) last.current = "";
    });
  }, [state]);
}
