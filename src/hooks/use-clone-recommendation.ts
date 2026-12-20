import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { commands } from "@/lib/bindings";
import { modelId } from "@/lib/models";
import { sharedSpeechRead, useSpeechCatalog } from "./use-speech-catalog";

const read = sharedSpeechRead(async (seconds: number) => {
  const choice = await commands.recommendCloneModel(seconds);
  return choice ? modelId(choice) : null;
});

/** A hint never becomes a saved draft. A pending read cannot replace a manual choice. */
export function useCloneRecommendation(duration: number | null | undefined) {
  const enabled = isTauri() && duration != null && duration > 0;
  const resources = useSpeechCatalog(enabled);
  const { catalogKey, attempt, loading, error } = resources;
  const key = JSON.stringify([catalogKey, attempt, duration]);
  const [settled, setSettled] = useState<{
    key: string;
    id: string | null;
    failed: boolean;
  }>();
  useEffect(() => {
    if (!enabled || duration == null || loading || error) return;
    let current = true;
    void read(key, duration).then(
      (id) => {
        if (current) setSettled({ key, id, failed: false });
      },
      () => {
        if (current) setSettled({ key, id: null, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [duration, enabled, key, loading, error]);
  const result = enabled && settled?.key === key ? settled : null;
  return {
    ...resources,
    recommended: result?.id,
    pending: enabled && !error && !result,
    failed: result?.failed === true,
  };
}
