export const budget = { requests: 1, inputBytes: 10, toolCalls: 0, toolBytes: 0 };
export const configuration = { selection: { connectionId: "c", modelId: "m" }, revision: 1 };
export const message = (text = "🙂") => ({ id: "answer", role: "assistant", content: text });
/** A reply as the host carries it: its text, then a record without text that keeps the reply's id. */
export const reply = (text = "🙂", id = "answer") => [
  { id, role: "assistant", content: text },
  { id, role: "assistant", content: "", metadata: { castglean: { runId: "run", status: "complete" } } },
];
export const page = (sequence = 0, status = "running", messages = [message()]) => ({
  session: { id: "session", projectId: "project", taskKind: "chapter_splitting", chapterId: null, title: "分章", configuration, budget, sequence },
  run: { id: "run", sessionId: "session", retryOf: null, status, configuration, baseRevision: 1, budget, error: null, workspaceContext: null },
  messages,
  records: messages.map((value) => ({ id: value.id, role: value.role, runId: "run", status: status === "running" ? "streaming" : "complete", usage: null, forkable: false, results: [], tools: {}, subagents: [] })),
  /** Set by a page that shows a subagent; see `agent-host-frames` for what the host derives. */
  declarations: [],
  runs: [], contexts: {}, before: null, castingProgress: {}, interrupts: [],
});
export function frame(snapshot, restore = true) {
  const events = [];
  if (restore && snapshot.run) events.push({ type: "RUN_STARTED", threadId: "session", runId: snapshot.run.id });
  events.push({ type: "MESSAGES_SNAPSHOT", messages: snapshot.messages });
  events.push({ type: "STATE_SNAPSHOT", snapshot: { interrupts: snapshot.interrupts } });
  if (snapshot.run && !["queued", "running", "cancelling"].includes(snapshot.run.status))
    events.push({ type: "RUN_FINISHED", threadId: "session", runId: snapshot.run.id, outcome: { type: snapshot.run.status === "cancelled" ? "cancelled" : "success" } });
  return { type: "events", cursor: snapshot.session.sequence, restore, page: snapshot, events };
}
