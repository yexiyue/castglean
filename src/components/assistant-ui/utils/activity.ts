import type { PartState, ToolCallMessagePartProps } from "@assistant-ui/react";
import { parseToolResult } from "../tools/tool-result";
import { type TaskViewState, taskStateOf } from "./task";

/** A reasoning run or a tool call, as a row shows it. */
export type ActivityPart = Extract<
  PartState,
  { type: "reasoning" | "tool-call" }
>;

export type ActivityState = TaskViewState;

/** Read-only calls look something up; the rest change something. */
const READ_TOOLS: ReadonlySet<string> = new Set([
  "directory",
  "search_headings",
  "read_context",
  "read_analysis",
  "read_source",
  "analyze_emotion",
]);

export type ActivityKind = "reasoning" | "read" | "run" | "task";

export type Activity = {
  readonly index: number;
  readonly kind: ActivityKind;
  readonly state: ActivityState;
};

/** A single casting checklist represents work in flight and accepted submissions. */
export function castingStepIds(parts: readonly PartState[]) {
  const ids = new Set<string>();
  for (const part of parts) {
    if (
      part.type !== "tool-call" ||
      part.isError ||
      (part.toolName !== "propose_auditions" &&
        part.toolName !== "finish_casting")
    )
      continue;
    const output = parseToolResult(part.result)?.output;
    const accepted =
      typeof output === "object" &&
      output !== null &&
      "ok" in output &&
      output.ok === true;
    if (
      (part.status.type === "running" && part.result == null) ||
      (accepted && part.status.type !== "incomplete")
    )
      ids.add(part.toolCallId);
  }
  return ids;
}

/** Only trailing prose is a conclusion. A persisted result can also stand on its own. */
export function completedTurnSummaryStart(
  parts: readonly PartState[],
  standsAlone: (toolName: string) => boolean,
  hasResult: boolean,
  hiddenToolCallIds?: ReadonlySet<string>,
) {
  let summaryStart = 0;
  let hasText = false;
  let hasProcess = false;
  for (const [index, part] of parts.entries()) {
    if (part.type === "tool-call" && hiddenToolCallIds?.has(part.toolCallId))
      continue;
    if (part.type === "text" && part.text.trim()) hasText = true;
    if (part.type !== "reasoning" && part.type !== "tool-call") continue;
    hasProcess ||=
      hasText || part.type === "reasoning" || !standsAlone(part.toolName);
    summaryStart = index + 1;
    hasText = false;
  }
  return hasProcess && (hasText || hasResult) ? summaryStart : undefined;
}

/** Only the collapsed summary can discount an earlier, successfully retried submission. */
export function unresolvedTurnFailures(
  parts: readonly PartState[],
  publishedAnalysis: boolean,
) {
  let failures = 0;
  let submitted = false;
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i];
    if (part.type !== "tool-call") continue;
    const state = activityState(part);
    if (publishedAnalysis && part.toolName === "finish_analysis") {
      if (submitted) continue;
      if (state === "done") {
        const output = parseToolResult(part.result)?.output;
        submitted =
          typeof output === "object" &&
          output !== null &&
          "ok" in output &&
          output.ok === true;
      }
    }
    if (state === "failed") failures++;
  }
  return failures;
}

const RUN_TOOLS = new Set([
  "compare_rules",
  "check_draft",
  "patch_annotations",
  "propose_characters",
]);

/** Interactive, delegated and unfamiliar calls own their row in the transcript. */
export function isGroupableActivity(part: PartState | undefined) {
  return (
    part?.type === "reasoning" ||
    (part?.type === "tool-call" &&
      (READ_TOOLS.has(part.toolName) || RUN_TOOLS.has(part.toolName)))
  );
}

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

/** Select one live step for the whole reply, including standalone tools and parallel calls. */
export function latestWorkingActivityIndex(parts: readonly PartState[]) {
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    if (
      (part?.type === "tool-call" || part?.type === "reasoning") &&
      activityState(part) === "working"
    )
      return index;
  }
  return -1;
}

export function summarizeActivities(activities: readonly Activity[]) {
  const counts: Record<ActivityKind, number> = {
    reasoning: 0,
    read: 0,
    run: 0,
    task: 0,
  };
  let waiting = false;
  let failed = 0;
  for (const activity of activities) {
    counts[activity.kind]++;
    if (activity.state === "waiting") waiting = true;
    if (activity.state === "failed") failed++;
  }
  return { counts, failed, waiting };
}

/**
 * Failed tool calls never show their response body: provider errors may
 * echo request payloads. The row still shows the failure.
 */
export function toolResultBody(
  part: Pick<ToolCallMessagePartProps, "isError" | "result">,
) {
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
