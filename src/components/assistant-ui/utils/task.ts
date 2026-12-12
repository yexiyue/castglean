"use client";

import type {
  ToolCallMessagePart,
  ToolCallMessagePartProps,
} from "@assistant-ui/react";
import { useState } from "react";
import { useIsomorphicLayoutEffect } from "./useIsomorphicLayoutEffect";

export type TaskViewState =
  | "working"
  | "waiting"
  | "done"
  | "failed"
  | "cancelled";

export type TaskTiming = NonNullable<ToolCallMessagePart["timing"]>;

const LABEL_KEYS = [
  "description",
  "task",
  "title",
  "name",
  "prompt",
  "query",
  "instructions",
];

function firstString(args: unknown, keys: readonly string[]) {
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * The task state in the host snapshot also covers running and resumed tasks.
 * Ordinary tools use their runtime status.
 */
export function taskStateOf(
  part: Pick<ToolCallMessagePartProps, "status" | "result" | "isError">,
): TaskViewState {
  const receipt =
    part.result && typeof part.result === "object" && "status" in part.result
      ? String(part.result.status)
      : undefined;
  if (receipt === "running") return "working";
  if (receipt === "completed") return "done";
  if (receipt === "interrupted") return "cancelled";
  if (receipt === "failed") return "failed";
  const { status, isError } = part;
  if (status.type === "running") return "working";
  if (status.type === "requires-action") return "waiting";
  if (status.type === "incomplete") {
    return status.reason === "cancelled" ? "cancelled" : "failed";
  }
  if (isError) return "failed";
  return "done";
}

export function taskLabel(toolName: string, args: unknown) {
  return firstString(args, LABEL_KEYS) ?? toolName;
}

export function formatElapsed(ms: number) {
  if (ms < 1000) return "<1s";
  const seconds = ms / 1000;
  if (seconds < 10) return `${(Math.floor(seconds * 10) / 10).toFixed(1)}s`;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
}

/** Subagent timing is projected by the host. Ordinary calls use runtime timing. */
export function taskTimingOf(
  part: Pick<ToolCallMessagePart, "result" | "timing">,
): TaskTiming | undefined {
  const result = part.result;
  if (!result || typeof result !== "object" || !("timing" in result))
    return part.timing;
  const timing = result.timing;
  if (!timing || typeof timing !== "object" || !("startedAtMs" in timing))
    return part.timing;
  const startedAt = Number(timing.startedAtMs);
  if (!Number.isSafeInteger(startedAt) || startedAt <= 0) return part.timing;
  if (!("completedAtMs" in timing) || timing.completedAtMs == null)
    return { startedAt };
  const completedAt = Number(timing.completedAtMs);
  return Number.isSafeInteger(completedAt) && completedAt >= startedAt
    ? { startedAt, completedAt }
    : { startedAt };
}

export function useTaskElapsed(
  timing: TaskTiming | undefined,
  running: boolean,
) {
  const ticking =
    timing !== undefined && timing.completedAt === undefined && running;
  const [now, setNow] = useState<number | undefined>(undefined);

  useIsomorphicLayoutEffect(() => {
    if (!ticking) return undefined;
    // The clock is read only after mount so a prerender never reads it; the
    // layout effect still catches the elapsed value up before the first paint.
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);

  if (timing === undefined) return undefined;
  if (timing.completedAt !== undefined) {
    return Math.max(0, timing.completedAt - timing.startedAt);
  }
  if (!ticking || now === undefined) return undefined;
  return Math.max(0, now - timing.startedAt);
}
