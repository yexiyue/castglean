import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import {
  commands,
  type ChapterAudioDeviceChoice,
  type ModelEntry,
} from "@/lib/bindings";
import { defaultNarrator } from "@/lib/narrator-choice";
import { useModelResources } from "./use-model-resources";

/** The common local Chinese voice can be verified before the full inventory finishes. */
export function useDefaultNarrator(
  enabled: boolean,
  device: ChapterAudioDeviceChoice | null,
) {
  const { entries, loading } = useModelResources();
  const scanning = enabled && isTauri() && loading && !entries.length;
  const [first, setFirst] = useState<ModelEntry[]>([]);
  useEffect(() => {
    if (!scanning) return;
    let live = true;
    void commands
      .listModels("kokoro", "1.1-zh-g2pw")
      .then((models) => {
        if (live) setFirst(models);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scanning]);
  return useMemo(
    () => defaultNarrator(scanning ? first : entries, device),
    [entries, first, scanning, device],
  );
}
