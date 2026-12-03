import { useState } from "react";
import type { AgentControl, AgentPage } from "@/lib/bindings";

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
          .flatMap((record) => record.subagents)
          .filter((task) => task.state === "running")
          .map((task) => [task.id, task] as const)
      : [],
  );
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
    async stopTask(id: string) {
      if (runningTasks.has(id)) await control(id, { kind: "stop" });
    },
  };
}
