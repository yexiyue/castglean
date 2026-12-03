import { expect, test } from "vitest";
import {
  activitiesOf,
  summarizeActivities,
  toolResultBody,
} from "../../src/components/assistant-ui/utils/activity.ts";

import { taskTimingOf } from "../../src/components/assistant-ui/utils/task.ts";

const tool = (name, status, result, isError = false) => ({
  type: "tool-call",
  toolName: name,
  status: { type: status },
  result,
  isError,
});

test("activity preserves the order of reasoning, reads and delegations across reply text", () => {
  const parts = [
    { type: "reasoning", status: { type: "complete" } },
    tool("directory", "complete", {}),
    { type: "text", text: "I checked the directory." },
    tool("finish_splitting", "complete", {}),
    tool("task", "complete", { status: "running" }),
    tool("compare_rules", "complete", {}, true),
  ];
  const activities = activitiesOf(parts, (name) => name === "finish_splitting");
  expect(activities).toEqual([
    { index: 0, kind: "reasoning", state: "done" },
    { index: 1, kind: "read", state: "done" },
    { index: 4, kind: "task", state: "working" },
    { index: 5, kind: "run", state: "failed" },
  ]);
  expect(summarizeActivities(activities, true)).toEqual({
    running: true,
    current: activities[2],
    waiting: undefined,
    failed: 1,
    finished: 2,
    counts: { reasoning: 1, read: 1, run: 1, task: 1 },
  });
  expect(summarizeActivities(activities, false).current).toBeUndefined();
});

test("a waiting request remains actionable and a failed result body stays hidden", () => {
  const waiting = tool("request_input", "requires-action");
  const failed = tool("directory", "complete", "PRIVATE_PROVIDER_RESPONSE", true);
  const activities = activitiesOf([waiting, failed], () => false);
  expect(summarizeActivities(activities, false).waiting).toBe(activities[0]);
  expect(toolResultBody(failed)).toBeUndefined();
  expect(toolResultBody(tool("directory", "complete", "result"))).toBe("result");
});

test("the persisted interval survives restore and a reopened task ticks again", () => {
  const source = { startedAtMs: "1764428473000", completedAtMs: "1764428474050" };
  const part = tool("task", "complete", { status: "completed", timing: source });
  expect(taskTimingOf(part)).toEqual({ startedAt: 1764428473000, completedAt: 1764428474050 });
  expect(taskTimingOf({
    ...part,
    result: { status: "running", timing: { ...source, completedAtMs: null } },
  })).toEqual({ startedAt: 1764428473000 });
});
