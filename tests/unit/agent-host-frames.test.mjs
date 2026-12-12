import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { AgUiThreadController } from "../../node_modules/@assistant-ui/react-ag-ui/src/runtime/AgUiThreadController.ts";
import { DesktopAgent, HOST_RUNTIME_OPTIONS } from "../../src/lib/ai/agent.ts";
import { PendingAiStarts } from "../../src/lib/ai/pending-starts.ts";
import { configuration } from "../helpers/ai-fixtures.mjs";

globalThis.window ??= { crypto: globalThis.crypto };
afterEach(() => clearMocks());

/**
 * Frames the Rust host derives, recorded through its real event hub while a
 * run is written the way the executor writes it
 * (`UPDATE_AGENT_FRAMES=1 cargo test recorded_host_frames`). One frame a line.
 */
const recording = (name) =>
  readFileSync(new URL(`../fixtures/agent-frames/${name}.json`, import.meta.url), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

/** One subscription's frames, delivered in order with a tick between them. */
async function deliver(channel, frames, observe) {
  for (const frame of frames) {
    expect(frame.type).toBe("events");
    channel.onmessage(frame);
    await new Promise((resolve) => setTimeout(resolve, 0));
    observe?.(frame);
  }
}

/**
 * A desktop session over a recording: the first page seeds the agent and the
 * host stream restores the thread. Each subscription the client opens
 * receives the next slice of the tape, as a run the user starts would.
 */
async function session(tape, { slices, start, observe } = {}) {
  const pending = [...(slices ?? [tape])];
  const failures = [];
  const calls = [];
  mockIPC((command, args) => {
    calls.push(command);
    if (command === "agent_subscribe")
      void deliver(args.channel, pending.shift() ?? [], (frame) => observe?.(core, frame));
  });
  const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  const agent = new DesktopAgent({
    sessionId: tape[0].page.session.id,
    binding: () => ({ configuration, confirmRebind: false, expectedProjectRevision: 1 }),
    revision: async () => 1,
    ensureSession: async () => {},
    onPage: () => {},
    failureText: () => "failed",
    onResync: () => failures.push("resync"),
    pending: new PendingAiStarts(),
    start: start ?? (async () => { throw new Error("must not start"); }),
  });
  const core = new AgUiThreadController({
    agent,
    logger: { debug() {}, error(...args) { failures.push(args.map(String).join(" ").slice(0, 400)); } },
    showThinking: true,
    autoCancelPendingToolCalls: false,
    ...HOST_RUNTIME_OPTIONS,
  });
  agent.restore(tape[0].page);
  const resume = () =>
    // A failed run is reported the way the desktop reports it: the restore rejects.
    core.resume({ parentId: null, sourceId: null, runConfig: {} }).catch((error) => {
      failures.push(`resume rejected: ${error.message}`);
    });
  const until = async (predicate) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error("condition timeout");
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };
  return { core, agent, failures, calls, warnings, resume, until };
}

/** A message as a line: its parts in order, each nested subagent under its call. */
function outline(message, indent = "") {
  if (message.role === "user") return [`${indent}user ${JSON.stringify(message.content)}`];
  const lines = [];
  for (const part of message.content) {
    if (part.type === "text") lines.push(`${indent}text ${JSON.stringify(part.text)}`);
    else if (part.type === "reasoning") lines.push(`${indent}reasoning ${JSON.stringify(part.text)}`);
    else if (part.type === "tool-call") {
      const result = part.result.reference ?? part.result.output ?? part.result;
      lines.push(`${indent}call ${part.toolName}(${part.toolCallId}) ${JSON.stringify(result)}${part.isError ? " ERROR" : ""}`);
      for (const child of part.messages ?? []) lines.push(...outline(child, indent + "    "));
    } else lines.push(`${indent}${part.type}`);
  }
  return [`${indent}${message.role} [${message.status.type}]`, ...lines];
}

const transcript = (core) => core.getMessages().flatMap((message) => outline(message)).join("\n");

/** What a finished subscription leaves behind. */
const finished = ({ failures, calls, warnings }, failure = []) => {
  expect(failures).toEqual(failure);
  expect(warnings.mock.calls).toEqual([]);
  expect(calls.filter((command) => command === "agent_subscribe")).toHaveLength(1);
  expect(calls).toContain("agent_acknowledge");
  expect(calls).toContain("agent_unsubscribe");
  expect(calls).not.toContain("agent_start");
};

test("a reply is one message whose parts follow the order the model worked in", async () => {
  const current = await session(recording("reply-order"));
  await current.resume();
  finished(current);
  expect(transcript(current.core)).toMatchInlineSnapshot(`
    "user [{"type":"text","text":"检查目录"}]
    assistant [complete]
    text "先看目录"
    call directory(c1) {"chapters":["第一章","第二章"]}
    reasoning "目录有两章"
    text "有两章""
  `);
  current.agent.close();
});

test("a segment that streams across frames keeps growing in place", async () => {
  const updates = [];
  const tape = recording("streaming");
  const current = await session(tape, {
    observe(core, frame) {
      if (frame.page.run?.status !== "running") return;
      const reply = frame.page.records.find((record) => record.role === "assistant");
      if (!reply) return;
      const live = core.getMessages().find((message) => message.id === reply.id);
      updates.push(live?.content.find((part) => part.type === "text")?.text);
    },
  });
  await current.resume();
  finished(current);
  expect(updates.filter(Boolean)).toEqual(
    expect.arrayContaining(["先", "先看", "先看目录"]),
  );
  expect(transcript(current.core)).toMatchInlineSnapshot(`
    "user [{"type":"text","text":"检查目录"}]
    assistant [complete]
    text "先看目录"
    reasoning "目录有两章"
    text "有两章""
  `);
  current.agent.close();
});

test("replay folds same-ID records while preserving distinct adjacent replies", async () => {
  const tape = recording("reply-order");
  const restored = structuredClone(tape.at(-1));
  const reply = restored.page.records.find((record) => record.role === "assistant");
  const index = restored.page.records.indexOf(reply);
  restored.page.records.splice(index, 0, { ...reply, id: "prior-reply" });
  const wireIndex = restored.page.messages.findIndex((message) => message.id === reply.id);
  restored.page.messages.splice(wireIndex, 0, {
    id: "prior-reply", role: "assistant", content: "前一次回复。",
  });
  restored.events.unshift(tape[0].events[0]);
  const current = await session([restored]);
  await current.resume();
  finished(current);
  const replies = current.core.getMessages().filter((message) => message.role === "assistant");
  expect(replies.map((message) => message.id)).toEqual(["prior-reply", reply.id]);
  expect(outline(replies[0])).toContain('text "前一次回复。"');
  expect(outline(replies[1])).toContain('text "有两章"');
  current.agent.close();
});

test("a delegate's transcript is nested where it was delegated, its own delegate included", async () => {
  const states = [];
  const current = await session(recording("nested-child"), {
    observe(core) {
      const reply = core.getMessages().at(-1);
      if (reply?.role !== "assistant") return;
      const outer = reply.content.find((part) => part.toolCallId === "outer");
      const inner = outer?.messages?.[0]?.content.find(
        (part) => part.toolCallId === "inner",
      );
      if (inner) states.push(inner.result?.status);
    },
  });
  await current.resume();
  finished(current);
  const settled = states.indexOf("completed");
  expect(settled).toBeGreaterThanOrEqual(0);
  expect(states.slice(settled + 1)).toContain("running");
  expect(transcript(current.core)).toMatchInlineSnapshot(`
    "user [{"type":"text","text":"检查目录"}]
    assistant [complete]
    text "先看目录"
    call task(task-a) {"status":"completed"}
        assistant [complete]
        call read_source(c-read) {"lines":48}
        text "窗口一有 48 行。"
    text "有两章。"
    user [{"type":"text","text":"检查目录"}]
    assistant [complete]
    text "再看一次目录"
    call task(outer) {"status":"completed"}
        assistant [complete]
        text "先读窗口。"
        call read_source(read) {"lines":48}
        reasoning "窗口一够了，内层去核对。"
        call task(inner) {"status":"completed"}
            assistant [complete]
            text "内层核对完成。补查无误。"
        text "核对完毕。"
    text "结论：两章。""
  `);
  current.agent.close();
});

test("a run that failed closes its delegate and leaves both incomplete", async () => {
  const current = await session(recording("stale-child"));
  await current.resume();
  finished(current, ["resume rejected: InvalidResponse"]);
  expect(transcript(current.core)).toMatchInlineSnapshot(`
    "user [{"type":"text","text":"检查目录"}]
    assistant [incomplete]
    text "正在分析第三章。"
    call task(stale) {"status":"interrupted"} ERROR
        assistant [incomplete]
        text "读了一半""
  `);
  current.agent.close();
});

test("a question stops the run on the reply that asked, and the answer continues the thread", async () => {
  const tape = recording("interrupt");
  // The first subscription ends where the run waits; the user's answer starts
  // the run that answers it, followed on a subscription of its own.
  const waiting = tape.findIndex((frame) => frame.page.run.status === "waiting_for_input") + 1;
  let starts = 0;
  const current = await session(tape, {
    slices: [tape.slice(0, waiting), tape.slice(waiting)],
    start: async (request) => {
      starts++;
      expect(request.input.messages).toEqual([]);
      expect(request.input.resume).toEqual([
        { interruptId: pending.interrupts[0].id, status: "resolved", payload: "数字标题" },
      ]);
      expect(request.input.forwardedProps).toEqual({ continueRunId: tape[waiting - 1].page.run.id });
      return tape[waiting].page.run;
    },
  });
  await current.resume();
  const pending = current.core.getPendingInterrupts();
  expect(pending.messageId).toBe(tape[waiting - 1].page.records.find((record) => record.role === "assistant").id);
  expect(pending.interrupts).toEqual([
    {
      id: expect.any(String),
      reason: "human_input",
      message: "标题用数字还是汉字？",
      responseSchema: { type: "string" },
      toolCallId: "ask",
    },
  ]);
  expect(starts).toBe(0);

  // The composer answers through the runtime, which starts the run that answers.
  await current.core.submitInterruptResponses([
    { interruptId: pending.interrupts[0].id, status: "resolved", payload: "数字标题" },
  ]);
  await current.until(
    () => !current.core.isLoading && current.calls.includes("agent_unsubscribe"),
  );
  expect(current.failures).toEqual([]);
  expect(current.warnings.mock.calls).toEqual([]);
  expect(starts).toBe(1);
  expect(current.calls.filter((command) => command === "agent_subscribe")).toHaveLength(2);
  expect(current.core.getPendingInterrupts()).toBeNull();
  expect(transcript(current.core)).toMatchInlineSnapshot(`
    "user [{"type":"text","text":"检查目录"}]
    assistant [complete]
    call request_input(ask) {"status":"waiting"}
    user [{"type":"text","text":"数字标题"}]
    assistant [complete]
    text "好的，标题用数字。""
  `);
  current.agent.close();
});
