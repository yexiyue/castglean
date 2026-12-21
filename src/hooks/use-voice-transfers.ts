import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands, events } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import {
  mergeVoiceTransfers,
  type VoiceError,
  type VoiceImportReceipt,
  type VoiceTaskSnapshot,
} from "@/lib/voices";

export function activeVoiceTask(task: VoiceTaskSnapshot) {
  return task.state === "Running" || task.state === "Cancelling";
}
export type VoiceExportAttempt = {
  scope: string | null;
  ids: string[];
  taskId: number | null;
  error: VoiceError | null;
};

export function useVoiceTransfers() {
  const [tasks, setTasks] = useState<VoiceTaskSnapshot[]>([]);
  const [error, setError] = useState<VoiceError | null>(null);
  const [exportAttempt, setExportAttempt] =
    useWorkspaceState<VoiceExportAttempt | null>(
      "voices",
      "exportAttempt",
      null,
    );
  const [exportSelections, setExportSelections] = useWorkspaceState<
    Partial<Record<number, Pick<VoiceExportAttempt, "scope" | "ids">>>
  >("voices", "exportSelections", {});
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  const dismissed = useRef(new Set<number>());
  const known = useRef(new Map<number, VoiceTaskSnapshot>());
  const primed = useRef(false);
  const receipts = useRef<VoiceImportReceipt[]>([]);
  const [receiptVersion, setReceiptVersion] = useState(0);
  const desktop = isTauri();
  // 全部成功的导入不在页面上留记录，回执排队等界面组件取走写成顶部提示。
  const applyUpdates = useCallback((updates: VoiceTaskSnapshot[]) => {
    const fresh = mergeVoiceTransfers(
      known.current,
      updates,
      dismissed.current,
      primed.current,
    );
    setTasks([...known.current.values()].sort((a, b) => a.id - b.id));
    if (!fresh.length) return;
    receipts.current.push(...fresh);
    setReceiptVersion((value) => value + 1);
  }, []);
  const takeReceipts = useCallback((): VoiceImportReceipt[] => {
    const waiting = receipts.current;
    receipts.current = [];
    return waiting;
  }, []);
  const refresh = useCallback(async () => {
    if (!desktop) return;
    const next = await commands.voiceTransferTasks();
    applyUpdates(next);
    primed.current = true;
  }, [desktop, applyUpdates]);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let stop: (() => void) | undefined;
    void events.voiceTransferEvent
      .listen((event) => {
        if (!active) return;
        applyUpdates([event.payload.task]);
      })
      .then((unlisten) => {
        if (!active) {
          unlisten();
          return;
        }
        stop = unlisten;
        void refresh().catch((cause) => {
          if (active) setError(cause as VoiceError);
        });
      })
      .catch((cause) => {
        if (active) setError(cause as VoiceError);
      });
    return () => {
      active = false;
      stop?.();
    };
  }, [desktop, applyUpdates, refresh]);
  const run = useCallback(
    async <T>(operation: () => Promise<T>): Promise<T | undefined> => {
      if (!desktop || inFlight.current) return;
      inFlight.current = true;
      setPending(true);
      setError(null);
      try {
        const result = await operation();
        await refresh();
        return result;
      } catch (cause) {
        setError(cause as VoiceError);
        return;
      } finally {
        inFlight.current = false;
        setPending(false);
      }
    },
    [desktop, refresh],
  );
  const startExport = (scope: string | null, ids: string[]) =>
    run(async () => {
      const attempt: VoiceExportAttempt = {
        scope,
        ids: [...ids],
        taskId: null,
        error: null,
      };
      setExportAttempt(attempt);
      try {
        const taskId = await commands.exportVoiceEntries(attempt.ids);
        if (taskId == null) {
          setExportAttempt(exportAttempt);
        } else {
          setExportSelections((current) => ({
            ...current,
            [taskId]: { scope, ids: attempt.ids },
          }));
          setExportAttempt({ ...attempt, taskId });
        }
      } catch (cause) {
        setExportAttempt({ ...attempt, error: cause as VoiceError });
      }
    });
  const exportTask = tasks.find((task) => task.id === exportAttempt?.taskId);
  const watchExport =
    exportAttempt?.taskId != null &&
    (!exportTask || activeVoiceTask(exportTask));
  useEffect(() => {
    if (!watchExport) return;
    const timer = window.setInterval(
      () => void refresh().catch(() => {}),
      1000,
    );
    return () => window.clearInterval(timer);
  }, [watchExport, refresh]);
  const cancel = useCallback(
    (id: number) => run(() => commands.cancelVoiceTransfer(id)),
    [run],
  );
  const dismiss = useCallback(
    async (id: number) => {
      await commands.dismissVoiceTransfer(id);
      dismissed.current.add(id);
      known.current.delete(id);
      setTasks((previous) => previous.filter((task) => task.id !== id));
      setExportAttempt((current) => (current?.taskId === id ? null : current));
      setExportSelections((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
    },
    [setExportAttempt, setExportSelections],
  );
  const revision = tasks
    .filter((task) => !activeVoiceTask(task) && task.kind === "Import")
    .map((task) => `${task.id}:${task.sequence}`)
    .join(",");
  return {
    tasks,
    exportAttempt,
    exportTask,
    exportSelections,
    startExport,
    error,
    pending,
    desktop,
    run,
    dismiss,
    cancel,
    revision,
    /** 有新的成功回执待领取时递增；界面组件据此调用 takeReceipts。 */
    receiptVersion,
    takeReceipts,
    busy: pending || tasks.some(activeVoiceTask),
  };
}
export type VoiceTransfers = ReturnType<typeof useVoiceTransfers>;
