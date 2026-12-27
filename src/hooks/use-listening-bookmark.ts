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

let playing = false;
let latest: ListeningBookmark | null = null;
let retryBookmark: ListeningBookmark | null = null;
export function playingForUpdate() {
  return playing;
}
export async function flushForUpdate() {
  // Capture playback before the pause clears it. For an already paused
  // player, let queued writes settle before retrying a failed position.
  const current = playing ? latest : null;
  if (!current) await writes;
  const position = current ?? retryBookmark;
  if (!position) return;
  retryBookmark = position;
  await persist(position);
  if (retryBookmark === position) retryBookmark = null;
}

export function useListeningBookmark(state: ChapterPlayerState) {
  const last = useRef("");
  useEffect(() => {
    const { target, unit, offsetMs } = state;
    playing = state.playing;
    latest = null;
    if (
      !isTauri() ||
      !target ||
      !unit ||
      state.clock === "clip" ||
      state.failed ||
      offsetMs == null
    )
      return;
    latest = {
      projectId: target.projectId,
      chapterId: target.chapterId,
      chapterTitle: target.chapterTitle,
      runId: target.runId,
      unitIndex: unit.index,
      offsetMs,
    };
    const key = JSON.stringify([
      target.runId,
      unit.index,
      Math.floor(offsetMs / 2000),
      state.playing,
    ]);
    if (key === last.current) return;
    last.current = key;
    const position = latest;
    void persist(position).then(
      () => {
        if (last.current === key) retryBookmark = null;
      },
      () => {
        if (last.current === key) {
          retryBookmark = position;
          last.current = "";
        }
      },
    );
  }, [state]);
}
