import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { commands, type ListeningBookmark } from "@/lib/bindings";
import type { ChapterPlayerState } from "./use-chapter-player";

/** Serialize writes so an older position cannot replace a newer one. */
let pending: ListeningBookmark | null = null;
let writing = false;
async function persist(bookmark: ListeningBookmark) {
  pending = bookmark;
  if (writing) return;
  writing = true;
  try {
    while (pending) {
      const next = pending;
      pending = null;
      await commands.saveListeningBookmark(next);
    }
  } finally {
    writing = false;
  }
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
