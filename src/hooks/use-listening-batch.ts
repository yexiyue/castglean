import { isTauri } from "@tauri-apps/api/core";
import { useMemo, useState, useSyncExternalStore } from "react";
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

export function useBatchAction(refresh: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(action: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await action();
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return { busy, failed, run };
}
