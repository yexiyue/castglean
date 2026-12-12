import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type ListeningBatch_Serialize as Batch,
} from "@/lib/bindings";

/** Notifications invalidate the read; rows and counts always come from the same committed snapshot. */
export function useListeningBatch(
  projectId: string | undefined,
  batchId: string | null = null,
) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [failed, setFailed] = useState(false);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    if (!projectId) return;
    const n = ++sequence.current;
    try {
      const next = await commands.listeningBatchStatus(projectId, batchId);
      if (n === sequence.current) {
        setBatch(next);
        setFailed(false);
      }
    } catch {
      if (n === sequence.current) setFailed(true);
    }
  }, [projectId, batchId]);
  useEffect(() => {
    setBatch(null);
    setFailed(false);
    if (!isTauri() || !projectId) return;
    let active = true;
    const sub = events.listeningBatchRequested.listen(({ payload }) => {
      if (
        active &&
        payload.projectId === projectId &&
        (!batchId || payload.batchId === batchId)
      )
        void refresh();
    });
    void sub.then(
      () => {
        if (active) void refresh();
      },
      () => {
        if (active) void refresh();
      },
    );
    return () => {
      active = false;
      sequence.current++;
      void sub.then(
        (f) => f(),
        () => {},
      );
    };
  }, [projectId, batchId, refresh]);
  const status = batch?.status;
  useEffect(() => {
    if (!isTauri() || (!status && !failed)) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await refresh();
      if (active) timer = setTimeout(() => void poll(), delay);
    };
    const delay = status === "running" || failed ? 800 : 5000;
    timer = setTimeout(() => void poll(), delay);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [status, failed, refresh]);
  return {
    batch:
      batch &&
      batch.projectId === projectId &&
      (!batchId || batch.id === batchId)
        ? batch
        : null,
    refresh,
    failed,
  };
}
