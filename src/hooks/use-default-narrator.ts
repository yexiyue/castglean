import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import { commands, type VoiceRef } from "@/lib/bindings";
import { defaultNarrator } from "@/lib/narrator-choice";
import { useModelResources } from "./use-model-resources";

/** The common local Chinese voice can be verified before the full inventory finishes. */
export function useDefaultNarrator(enabled: boolean) {
  const { entries, loading } = useModelResources();
  const scanning = enabled && isTauri() && loading && !entries.length;
  const [first, setFirst] = useState<VoiceRef | null>(null);
  useEffect(() => {
    if (!scanning) return;
    let live = true;
    void commands
      .listModels("kokoro", "1.1-zh-g2pw")
      .then((models) => {
        if (live) setFirst(defaultNarrator(models));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [scanning]);
  return useMemo(
    () => (scanning ? first : defaultNarrator(entries)),
    [entries, first, scanning],
  );
}
