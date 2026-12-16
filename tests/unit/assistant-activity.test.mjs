import { expect, test } from "vitest";
import {
  activitiesOf,
  castingStepIds,
  completedTurnSummaryStart,
  latestWorkingActivityIndex,
  summarizeActivities,
  toolResultBody,
  unresolvedTurnFailures,
} from "../../src/components/assistant-ui/utils/activity.ts";

import { taskTimingOf } from "../../src/components/assistant-ui/utils/task.ts";

const tool = (name, status, result, isError = false) => ({
  type: "tool-call",
  toolName: name,
  status: { type: status },
  result,
  isError,
});

test("fold only a process with a trailing answer or a reviewable result", () => {
  const text = (text) => ({ type: "text", text });
  const read = tool("directory", "complete", {});
  const card = tool("finish_splitting", "complete", {});
  const start = (parts, result = false) => completedTurnSummaryStart(parts, name => name === "finish_splitting", result);
  expect(start([text("a"), read, text("b"), text("c")])).toBe(2);
  expect(start([text("a"), read, text(" ")])).toBeUndefined();
  expect(start([text("a"), read, card], true)).toBe(3);
  expect(start([text("a"), text("b")])).toBeUndefined();
  expect(start([card], true)).toBeUndefined();
});

test("a casting plan covers only its live and accepted tools, keeping failures and other work visible", () => {
  const proposal = (id, status, result, error) => ({
    ...tool("propose_auditions", status, result, error), toolCallId: id,
  });
  const parts = [
    proposal("generating", "running"),
    proposal("approved", "complete", JSON.stringify({ output: { ok: true } })),
    proposal("declined", "complete", { output: { ok: false } }),
    proposal("interrupted", "incomplete", { output: { ok: true } }),
    proposal("errored", "complete", { output: { ok: true } }, true),
    { ...tool("finish_casting", "complete", { output: { ok: true } }), toolCallId: "saved" },
    { ...tool("directory", "complete", { output: { ok: true } }), toolCallId: "elsewhere" },
  ];
  const hidden = castingStepIds(parts);
  expect([...hidden]).toEqual(["generating", "approved", "saved"]);
  expect(completedTurnSummaryStart(parts.slice(0, 2), () => false, true, hidden)).toBeUndefined();
  expect(completedTurnSummaryStart(parts, () => false, true, hidden)).toBe(7);
});

test("only a later confirmed submission in a published chapter analysis resolves its failed attempts", () => {
  const failed = tool("finish_analysis", "complete", {}, true);
  const accepted = tool("finish_analysis", "complete", JSON.stringify({ output: { ok: true } }));
  const other = tool("read_source", "complete", {}, true);
  const parts = [failed, other, failed, accepted];
  expect(unresolvedTurnFailures(parts, true)).toBe(1);
  expect(unresolvedTurnFailures(parts, false)).toBe(3);
  expect(unresolvedTurnFailures([accepted, failed], true)).toBe(1);
  expect(unresolvedTurnFailures([failed, tool("finish_analysis", "complete", { output: { ok: false } })], true)).toBe(1);
  expect(unresolvedTurnFailures([failed, tool("finish_analysis", "running", { output: { ok: true } })], true)).toBe(1);
  expect(summarizeActivities(activitiesOf(parts, () => false)).failed).toBe(3);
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
  expect(summarizeActivities(activities)).toEqual({
    waiting: false,
    failed: 1,
    counts: { reasoning: 1, read: 1, run: 1, task: 1 },
  });
  expect(latestWorkingActivityIndex(parts)).toBe(4);
  expect(latestWorkingActivityIndex([...parts, tool("finish_splitting", "running")])).toBe(6);
  expect(latestWorkingActivityIndex([...parts, { type: "reasoning", status: { type: "running" } }])).toBe(6);
});

test("a waiting request remains actionable and a failed result body stays hidden", () => {
  const waiting = tool("request_input", "requires-action");
  const failed = tool("directory", "complete", "PRIVATE_PROVIDER_RESPONSE", true);
  const activities = activitiesOf([waiting, failed], () => false);
  expect(summarizeActivities(activities).waiting).toBe(true);
  expect(latestWorkingActivityIndex([waiting, failed])).toBe(-1);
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
