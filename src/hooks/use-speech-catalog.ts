import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { events } from "@/lib/bindings";
import { variantOf } from "@/lib/models";
import { useModelResources } from "./use-model-resources";

// Share only in-flight reads. Settled values belong to the requesting view.
export function sharedSpeechRead<Input, Result>(
  load: (input: Input) => Promise<Result>,
) {
  const pending = new Map<string, Promise<Result>>();
  return (key: string, input: Input): Promise<Result> => {
    const existing = pending.get(key);
    if (existing) return existing;
    const request = load(input).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
  };
}

// Download progress alone does not change which models can be selected.
export function useSpeechCatalog(enabled: boolean) {
  const { entries, loading, error, refresh } = useModelResources();
  const catalogKey = JSON.stringify(
    entries.map((entry) => [
      entry.backend,
      entry.model,
      variantOf(entry.resource),
      entry.available_devices,
    ]),
  );
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let current = true;
    const subscription = events.ttsPreferencesChanged.listen(() => {
      if (current) setAttempt((value) => value + 1);
    });
    return () => {
      current = false;
      void subscription.then(
        (unlisten) => unlisten(),
        () => {},
      );
    };
  }, [enabled]);
  return {
    entries,
    refresh,
    loading,
    error,
    catalogKey,
    attempt,
    retry: () => {
      if (error) void refresh();
      else setAttempt((value) => value + 1);
    },
  };
}
