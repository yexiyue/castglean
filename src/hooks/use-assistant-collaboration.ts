import { useState } from "react";
import type {
  AgentControl,
  AgentPage_Serialize as AgentPage,
} from "@/lib/bindings";

type Destination = {
  runId: string;
  taskId: string;
};

export function useAssistantCollaboration(
  page: AgentPage | null,
  control: (target: string | null, action: AgentControl) => Promise<void>,
  readOnly: boolean,
) {
  const [destination, setDestination] = useState<Destination>();
  const [stops, setStops] = useState<Record<string, "pending" | "failed">>({});
  const run = page?.run;
  const enabled =
    !readOnly &&
    run?.status === "running" &&
    run.workspaceContext?.action === "auto" &&
    !run.workspaceContext.selection;
  const runningTasks = new Map(
    enabled && page
      ? page.records
          .filter((record) => record.runId === run.id)
          .flatMap((record) => record.subagents ?? [])
          .filter((task) => task.state === "running")
          .map((task) => [task.id, task] as const)
      : [],
  );
  // A resumed task can have the same tool id and a new start time.
  const stopKeys = new Map(
    Array.from(runningTasks, ([id, task]) => [
      id,
      JSON.stringify([page?.session.id, run?.id, id, task.timing?.startedAtMs]),
    ]),
  );
  const activeKeys = new Set(stopKeys.values());
  if (Object.keys(stops).some((key) => !activeKeys.has(key))) {
    setStops(
      Object.fromEntries(
        Object.entries(stops).filter(([key]) => activeKeys.has(key)),
      ),
    );
  }
  const task =
    destination && destination.runId === run?.id
      ? runningTasks.get(destination.taskId)
      : undefined;
  if (destination && !task) setDestination(undefined);

  return {
    enabled,
    runningTask: (id: string) => runningTasks.get(id),
    target: task && destination ? { task, focusToken: destination } : undefined,
    focusTask(id: string) {
      if (run && runningTasks.has(id)) {
        setDestination({ runId: run.id, taskId: id });
      }
    },
    clearTarget: () => setDestination(undefined),
    async send(text: string) {
      await control(task?.id ?? null, { kind: "message", text });
      setDestination((current) =>
        current === destination ? undefined : current,
      );
    },
    stopState: (id: string) => stops[stopKeys.get(id) ?? ""],
    async stopTask(id: string) {
      const key = stopKeys.get(id);
      if (!key || stops[key] === "pending") return;
      setStops((previous) => ({ ...previous, [key]: "pending" }));
      try {
        await control(id, { kind: "stop" });
      } catch {
        setStops((previous) =>
          previous[key] ? { ...previous, [key]: "failed" } : previous,
        );
      }
    },
  };
}
