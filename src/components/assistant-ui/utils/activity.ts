import type { PartState, ToolCallMessagePartProps } from "@assistant-ui/react";
import { taskStateOf, type TaskViewState } from "./task";

/** A reasoning run or a tool call, as a row shows it. */
export type ActivityPart = Extract<PartState, { type: "reasoning" | "tool-call" }>;

export type ActivityState = TaskViewState;

/** Read-only calls look something up; the rest change something. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  "directory",
  "search_headings",
  "read_context",
  "read_analysis",
  "read_source",
]);

export type ActivityKind = "reasoning" | "read" | "run" | "task";

export type Activity = {
  readonly index: number;
  readonly kind: ActivityKind;
  readonly state: ActivityState;
};

export function activityKind(part: ActivityPart): ActivityKind {
  if (part.type === "reasoning") return "reasoning";
  if (part.toolName === "task") return "task";
  return READ_TOOLS.has(part.toolName) ? "read" : "run";
}

export function activityState(part: ActivityPart): ActivityState {
  if (part.type === "tool-call") return taskStateOf(part);
  const status = part.status?.type;
  return status === "running"
    ? "working"
    : status === "incomplete"
      ? "cancelled"
      : "done";
}

/**
 * The reply's activity in the order it happened. A call with a result
 * surface of its own stands for its step already and is left out.
 */
export function activitiesOf(
  parts: readonly PartState[],
  standsAlone: (toolName: string) => boolean,
): Activity[] {
  const activities: Activity[] = [];
  parts.forEach((part, index) => {
    if (part.type === "reasoning") {
      activities.push({ index, kind: "reasoning", state: activityState(part) });
    } else if (part.type === "tool-call" && !standsAlone(part.toolName)) {
      activities.push({
        index,
        kind: activityKind(part),
        state: activityState(part),
      });
    }
  });
  return activities;
}

export type ActivitySummary = {
  /** The assistant is still working on the reply. */
  readonly running: boolean;
  /** The activity still at work; `undefined` while the assistant works between steps. */
  readonly current: Activity | undefined;
  /** The activity waiting on the user, when one is. */
  readonly waiting: Activity | undefined;
  /** Activities that ended in failure. */
  readonly failed: number;
  /** Activities that ended well. */
  readonly finished: number;
  readonly counts: Readonly<Record<ActivityKind, number>>;
};

export function summarizeActivities(
  activities: readonly Activity[],
  messageRunning: boolean,
): ActivitySummary {
  const counts: Record<ActivityKind, number> = {
    reasoning: 0,
    read: 0,
    run: 0,
    task: 0,
  };
  let current: Activity | undefined;
  let waiting: Activity | undefined;
  let failed = 0;
  let finished = 0;
  for (const activity of activities) {
    counts[activity.kind] += 1;
    switch (activity.state) {
      case "working":
        current = activity;
        break;
      case "waiting":
        waiting = activity;
        break;
      case "failed":
        failed += 1;
        break;
      case "done":
        finished += 1;
        break;
      default:
        break;
    }
  }
  return {
    running: messageRunning,
    current: messageRunning ? current : undefined,
    waiting,
    failed,
    finished,
    counts,
  };
}

/**
 * Failed tool calls never show their response body: provider errors may
 * echo request payloads. The row still shows the failure.
 */
export function toolResultBody(part: Pick<ToolCallMessagePartProps, "isError" | "result">) {
  return part.isError ? undefined : part.result;
}

/**
 * A value as a person reads it: JSON with one field per line. Whatever is
 * not JSON is shown as it is.
 */
export function readableValue(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    const json = JSON.stringify(value, null, 2);
    return json === undefined ? String(value) : json;
  } catch {
    return "[Unserializable value]";
  }
}
