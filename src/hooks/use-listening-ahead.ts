import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { prepareAhead } from "@/lib/listening-ahead";
import type { ChapterPlayerState } from "./use-chapter-player";

export function useListeningAhead(state: ChapterPlayerState) {
  const [revision, setRevision] = useState(0);
  const { chapterId, projectId, mode } = state.target ?? {};
  const playing =
    state.playing &&
    !!(state.continueBook || state.batchId) &&
    state.clock !== "clip";
  useEffect(() => {
    const listener = (event: Event) => {
      if ((event as CustomEvent).detail === projectId)
        setRevision((value) => value + 1);
    };
    window.addEventListener("listening-ahead", listener);
    return () => window.removeEventListener("listening-ahead", listener);
  }, [projectId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: an explicit preference change recalculates the current window.
  useEffect(() => {
    if (!isTauri() || !playing || !chapterId || !projectId || !mode) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      void prepareAhead(projectId, chapterId, mode, () => live).catch(
        (reason) => {
          if (live && reason === "busy") timer = setTimeout(attempt, 5000);
        },
      );
    };
    timer = setTimeout(attempt, 650);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [playing, chapterId, projectId, mode, revision]);
}
