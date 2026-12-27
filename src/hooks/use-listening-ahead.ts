import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { prepareAhead } from "@/lib/listening-ahead";
import { createListeningAheadFlag } from "@/lib/listening-ahead-flag";
import { useOnboardingState } from "@/lib/onboarding-state";
import type { ChapterPlayerState } from "./use-chapter-player";

export function useListeningAhead(state: ChapterPlayerState) {
  const [revision, setRevision] = useState(0);
  const { loading, telemetryDisabled, telemetrySaving, telemetry } =
    useOnboardingState();
  const [paused, setPaused] = useState(false);
  const [flag] = useState(() => createListeningAheadFlag(setPaused));
  useEffect(() => {
    flag.sync({ loading, telemetryDisabled, telemetrySaving, telemetry });
  }, [flag, loading, telemetryDisabled, telemetrySaving, telemetry]);
  useEffect(() => flag.reset, [flag]);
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
    if (paused || !isTauri() || !playing || !chapterId || !projectId || !mode)
      return;
    let live = true;
    // Also guard reads already in flight before React cleans up this effect.
    const allowed = () => live && !flag.paused();
    let timer: ReturnType<typeof setTimeout>;
    const attempt = () => {
      void prepareAhead(projectId, chapterId, mode, allowed).catch((reason) => {
        if (allowed() && reason === "busy") timer = setTimeout(attempt, 5000);
      });
    };
    timer = setTimeout(attempt, 650);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [playing, chapterId, projectId, mode, revision, paused, flag]);
}
