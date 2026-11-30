import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands, events } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import type { VoiceError, VoiceTaskSnapshot } from "@/lib/voices";

export function activeVoiceTask(task: VoiceTaskSnapshot) {
  return task.state === "Running" || task.state === "Cancelling";
}
function mergeTasks(
  previous: VoiceTaskSnapshot[],
  updates: VoiceTaskSnapshot[],
  dismissed: Set<number>,
) {
  const tasks = new Map(
    previous
      .filter((task) => !dismissed.has(task.id))
      .map((task) => [task.id, task]),
  );
  for (const task of updates) {
    if (dismissed.has(task.id)) continue;
    const old = tasks.get(task.id);
    if (!old || task.sequence > old.sequence) tasks.set(task.id, task);
  }
  return [...tasks.values()].sort((a, b) => a.id - b.id);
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
  const desktop = isTauri();
  const refresh = useCallback(async () => {
    if (!desktop) return;
    const next = await commands.voiceTransferTasks();
    setTasks((previous) => mergeTasks(previous, next, dismissed.current));
  }, [desktop]);
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    let stop: (() => void) | undefined;
    void events.voiceTransferEvent
      .listen((event) => {
        if (active)
          setTasks((previous) =>
            mergeTasks(previous, [event.payload.task], dismissed.current),
          );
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
  }, [desktop, refresh]);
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
    busy: pending || tasks.some(activeVoiceTask),
  };
}
export type VoiceTransfers = ReturnType<typeof useVoiceTransfers>;
