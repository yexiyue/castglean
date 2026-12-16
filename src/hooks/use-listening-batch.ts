import { isTauri } from "@tauri-apps/api/core";
import { useMemo, useSyncExternalStore } from "react";
import { listeningBatchSource } from "@/lib/listening-batches";

/** Read a shared host snapshot without granting a historical batch playback. */
export function useListeningBatch(
  projectId: string | undefined,
  batchId: string | null = null,
) {
  const source = useMemo(
    () => listeningBatchSource(isTauri() ? projectId : undefined, batchId),
    [projectId, batchId],
  );
  const snapshot = useSyncExternalStore(source.subscribe, source.snapshot);
  return { ...snapshot, refresh: source.refresh };
}
