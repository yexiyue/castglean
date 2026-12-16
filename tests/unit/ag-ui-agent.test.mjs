import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { commands } from "../../src/lib/bindings.ts";
import { DesktopAgent } from "../../src/lib/ai/agent.ts";
import { PendingAiStarts } from "../../src/lib/ai/pending-starts.ts";
import { configuration, page, frame } from "../helpers/ai-fixtures.mjs";

globalThis.window ??= { crypto: globalThis.crypto };
afterEach(() => clearMocks());
const input = { threadId: "session", runId: "run", messages: [{ id: "user", role: "user", content: "检查章节" }] };
function agent(overrides = {}) {
  return new DesktopAgent({ sessionId: "session", binding: () => ({ configuration, confirmRebind: false, expectedProjectRevision: 1 }),
    revision: async () => 1, ensureSession: async () => {}, onPage: () => {}, failureText: () => "请求失败",
    onResync: () => {}, pending: new PendingAiStarts(), start: (request) => commands.agentStart(request), ...overrides });
}
async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error("condition timeout"); await new Promise((resolve) => setTimeout(resolve, 1)); }
}

test("the real AG-UI client reconstructs committed messages with one start and a legal terminal", async () => {
  const calls = []; const current = page(4, "succeeded");
  mockIPC((name, args) => {
    calls.push(name);
    if (name === "agent_start") return current.run;
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent(); client.setMessages(input.messages);
  await client.runAgent({ runId: "run" });
  assert.equal(client.messages.at(-1).content, "🙂");
  assert.equal(calls.filter((name) => name === "agent_start").length, 1);
  assert.ok(calls.includes("agent_acknowledge"));
  assert.ok(calls.includes("agent_unsubscribe"));
});

test("observable teardown and read-only reconnect never cancel or restart work", async () => {
  const calls = []; const channels = []; const current = page(3);
  mockIPC((name, args) => {
    calls.push(name);
    if (name === "agent_start") return current.run;
    if (name === "agent_subscribe") { channels.push(args.channel); args.channel.onmessage(frame(current)); }
  });
  const client = agent();
  const reading = client.run(input).subscribe(() => {});
  await until(() => channels.length === 1);
  reading.unsubscribe();
  const reconnecting = client.connectAgent({ runId: "run" });
  await until(() => channels.length === 2);
  channels[1].onmessage(frame(page(4, "succeeded"), false));
  await reconnecting;
  assert.equal(calls.filter((name) => name === "agent_start").length, 1);
  assert.equal(calls.includes("agent_cancel"), false);
});

test("a stop during acceptance cancels only the accepted identity", async () => {
  let accept; const calls = []; const current = page(2, "cancelled");
  mockIPC((name, args) => {
    calls.push([name, args]);
    if (name === "agent_start") return new Promise((resolve) => { accept = () => resolve({ ...current.run, status: "queued" }); });
    if (name === "agent_cancel") return current.run;
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent();
  const done = new Promise((resolve, reject) => client.run(input).subscribe({ complete: resolve, error: reject }));
  await until(() => accept);
  const stopping = client.stop(); accept(); await stopping; await done;
  assert.deepEqual(calls.filter(([name]) => name === "agent_cancel").map(([, args]) => args.runId), ["run"]);
  client.close();
  assert.equal(calls.filter(([name]) => name === "agent_cancel").length, 1);
});

test("unknown acceptance is recovered by lookup using the same frozen request", async () => {
  const calls = []; const current = page(3, "succeeded"); const pending = new PendingAiStarts();
  mockIPC((name, args) => {
    calls.push([name, args]);
    if (name === "agent_start") throw new Error("response lost");
    if (name === "agent_request_status") return current.run;
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent({ pending });
  await new Promise((resolve, reject) => client.run(input).subscribe({ complete: resolve, error: reject }));
  assert.equal(calls.filter(([name]) => name === "agent_start").length, 1);
  assert.equal(pending.hasPending(), false);
  assert.equal(calls.find(([name]) => name === "agent_request_status")[1].request.input.runId, "run");
});

test("unresolved acceptance survives agent replacement and blocks another start", async () => {
  const pending = new PendingAiStarts(); let starts = 0;
  mockIPC((name) => { if (name === "agent_start") { starts++; throw new Error("lost"); } if (name === "agent_request_status") throw new Error("offline"); });
  const first = agent({ pending });
  await assert.rejects(new Promise((resolve, reject) => first.run(input).subscribe({ complete: resolve, error: reject })));
  const second = agent({ pending });
  await assert.rejects(new Promise((resolve, reject) => second.run({ ...input, runId: "another" }).subscribe({ complete: resolve, error: reject })));
  assert.equal(starts, 1);
  assert.equal(pending.get("session").input.runId, "run");
});

test("a delivery gap requests a read-only rebuild instead of consuming an invalid tail", async () => {
  let channel; let resync = 0; const current = page(2);
  mockIPC((name, args) => { if (name === "agent_start") return current.run; if (name === "agent_subscribe") { channel = args.channel; channel.onmessage(frame(current)); } });
  const client = agent({ onResync: () => resync++ }); const received = [];
  const stream = client.run(input).subscribe((event) => received.push(event));
  await until(() => channel);
  channel.onmessage(frame(page(4), false));
  assert.equal(resync, 1);
  assert.equal(received.filter((event) => event.type === "MESSAGES_SNAPSHOT").length, 1);
  stream.unsubscribe();
});

test("composer acceptance waits for the host rather than runtime append", async () => {
  let accept; let accepted = false;
  const current = page(3, "succeeded");
  mockIPC((name, args) => {
    if (name === "agent_start") return new Promise((resolve) => { accept = () => resolve(current.run); });
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent();
  const submission = client.submit(() => { client.run(input).subscribe({ error: () => {} }); }).then(() => { accepted = true; });
  await until(() => accept);
  assert.equal(accepted, false);
  accept(); await submission;
  assert.equal(accepted, true);
});

test("loading older native history keeps its task identity on read-only replay", async () => {
  const current = page(10, "succeeded"); current.before = 20;
  const old = page(4, "succeeded"); old.before = null;
  old.messages = [{ id:"older", role:"assistant", content:"旧任务结果" }];
  old.records = [{id:"older",runId:"older-run",status:"complete",usage:null,results:[],tools:{}}];
  let starts = 0;
  mockIPC((name, args) => {
    if (name === "agent_start") { starts++; return current.run; }
    if (name === "agent_history") return old;
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent(); client.restore(current);
  await client.loadOlder();
  const received = [];
  await new Promise((resolve, reject) => client.connect().subscribe({next:(event)=>received.push(event),complete:resolve,error:reject}));
  assert.equal(starts, 0);
  assert.equal(client.snapshot().messages.filter(message=>message.id === "older").length, 1);
  assert.ok(received.every(event=>event.type !== "SUBAGENT_STARTED"));
  assert.ok(received.every(event=>event.type !== "SUBAGENT_FINISHED"));
});

test.each(["pagination", "window advance"])(
  "a read-only reconnect preserves subagent attribution after %s",
  async (source) => {
  const current = page(10, "succeeded");
  current.before = 20;
  const old = page(4, "succeeded");
  old.messages = [
    { id: "older", role: "assistant", toolCalls: [{ id: "child", type: "function", function: { name: "task", arguments: "{}" } }] },
    { id: "child:reply", role: "assistant", subagentRunId: "child", content: "已检查目录" },
  ];
  old.records = [{
    id: "older", role: "assistant", runId: "older-run", status: "complete", results: [], tools: {},
    subagents: [{ id: "child", title: "核对目录", state: "completed" }],
  }];
  // The host derives a page's declarations; the client forwards them, it does not rebuild them.
  old.declarations = [
    { type: "SUBAGENT_STARTED", subagentRunId: "child", parentToolCallId: "child", parentMessageId: "older", name: "核对目录" },
    { type: "SUBAGENT_FINISHED", subagentRunId: "child" },
  ];
  mockIPC((name, args) => {
    if (name === "agent_history") return old;
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
    if (name === "agent_start") assert.fail("reconnecting must leave work untouched");
  });
  const client = agent();
  if (source === "pagination") {
    client.restore(current);
    await client.loadOlder();
  } else {
    client.restore(old);
    client.restore(current);
  }
  const events = [];
  await new Promise((resolve, reject) => client.connect().subscribe({
    next: (event) => events.push(event),
    complete: resolve,
    error: reject,
  }));
  const start = events.findIndex((event) => event.type === "SUBAGENT_STARTED");
  const snapshot = events.findIndex((event) => event.type === "MESSAGES_SNAPSHOT");
  assert.ok(start >= 0 && start < snapshot);
  assert.equal(events[start].parentToolCallId, "child");
  assert.equal(events[start].parentMessageId, "older");
  assert.ok(events[snapshot].messages.some((message) => message.subagentRunId === "child"));
  },
);

test("an official answer validation rejection releases the acceptance waiter without creating a request", async () => {
  const calls = [];
  mockIPC((name) => {calls.push(name);});
  const client = agent();
  await assert.rejects(client.submit(async () => { throw new Error("expired_interrupt"); }), /expired_interrupt/);
  await assert.rejects(client.submit(async () => { throw new Error("incomplete_answers"); }), /incomplete_answers/);
  assert.equal(calls.includes("agent_start"), false);
});

test("stop intent made before the runtime dispatch cancels the eventual accepted run once", async () => {
  const calls=[];const current=page(2,"cancelled");
  mockIPC((name,args)=>{
    calls.push([name,args]);
    if(name==="agent_start")return {...current.run,status:"queued"};
    if(name==="agent_cancel")return current.run;
    if(name==="agent_subscribe")args.channel.onmessage(frame(current));
  });
  const client=agent();
  const accepted=client.submit(()=>{});
  await client.stop();
  await new Promise((resolve,reject)=>client.run(input).subscribe({complete:resolve,error:reject}));
  await accepted;
  assert.equal(calls.filter(([name])=>name==="agent_cancel").length,1);
});

test("live window shifts preserve every loaded message and task after reaching the start of history", async () => {
  function history(sequence, first, last) {
    const value = page(sequence, "running", Array.from({length: last - first + 1}, (_, index) => ({
      id: `message-${first + index}`, role: "assistant", content: `保存的解释 ${first + index}`,
    })));
    value.before = first > 1 ? first : null;
    return value;
  }
  const current = history(40, 21, 40);
  current.records[0].results = [{kind:"chapter_analysis",id:"saved-result",summary:"待审阅"}];
  const old = history(40, 1, 20);
  let channel;
  mockIPC((name, args) => {
    if (name === "agent_history") return old;
    if (name === "agent_subscribe") {channel = args.channel; channel.onmessage(frame(current));}
  });
  const client = agent();
  client.restore(current);
  await client.loadOlder();
  const stream = client.connect().subscribe({error: error => {throw error;}});
  await until(() => channel);
  const next = history(41, 22, 41);
  channel.onmessage(frame(next, false));
  assert.deepEqual(client.snapshot().messages.map(message => message.id), Array.from({length:41}, (_, i) => `message-${i + 1}`));
  assert.equal(client.snapshot().before, null);
  assert.equal(client.snapshot().records.find(record => record.id === "message-21").results[0].id, "saved-result");
  const updated = history(42, 23, 42);
  channel.onmessage(frame(updated, false));
  assert.equal(client.snapshot().messages.length, 42);
  stream.unsubscribe();
});

test("a cancellation failure after acceptance keeps the accepted run subscribed and never rejects the send", async () => {
  let accept;
  let channel;
  const calls = [];
  const stopErrors = [];
  const pending = new PendingAiStarts();
  const current = page(2, "running");
  mockIPC((name, args) => {
    calls.push(name);
    if (name === "agent_start") return new Promise(resolve => {accept = () => resolve(current.run);});
    if (name === "agent_cancel") throw "storage_failed";
    if (name === "agent_subscribe") {channel = args.channel; channel.onmessage(frame(current));}
  });
  const client = agent({pending, onStopError: error => stopErrors.push(error)});
  let stream;
  const accepted = client.submit(() => {stream = client.run(input).subscribe({error: error => {throw error;}});});
  await until(() => accept);
  const stopped = assert.rejects(client.stop(), error => error === "storage_failed");
  accept();
  assert.equal((await accepted).id, "run");
  await stopped;
  await until(() => stopErrors.length === 1 && channel);
  assert.equal(pending.hasPending(), false);
  assert.equal(client.snapshot().run.status, "running");
  assert.equal(calls.filter(name => name === "agent_start").length, 1);
  assert.equal(calls.filter(name => name === "agent_cancel").length, 1);
  channel.onmessage(frame(page(3, "succeeded"), false));
  assert.equal(client.snapshot().run.status, "succeeded");
  stream.unsubscribe();
});

test("a disjoint reconnect window reopens paging so the middle history gap can be filled", async () => {
  function slice(first, last, sequence = 80) {
    const snapshot = page(sequence, "succeeded", Array.from({length: last-first+1}, (_, index) => ({
      id:`message-${first+index}`,role:"assistant",content:`消息 ${first+index}`,
    })));
    snapshot.before = first === 1 ? null : first;
    return snapshot;
  }
  const requested = [];
  mockIPC((name, args) => {
    if (name === "agent_history") {
      requested.push(args.before);
      return slice(Math.max(1,args.before-20),args.before-1);
    }
  });
  const emptyClient = agent();
  emptyClient.restore(page(0, "running", []));
  emptyClient.restore(slice(61,80));
  assert.equal(emptyClient.snapshot().before,61);
  const client = agent();
  client.restore(slice(1,20,20));
  client.restore(slice(26,45,45));
  client.restore(slice(61,80));
  assert.equal(client.snapshot().before,61);
  assert.equal(client.snapshot().messages.length,60);
  await client.loadOlder();
  assert.equal(client.snapshot().messages.length,75);
  while (client.snapshot().before !== null) await client.loadOlder();
  assert.deepEqual(requested,[61,41,21]);
  assert.deepEqual(client.snapshot().messages.map(message=>message.id),Array.from({length:80},(_,index)=>`message-${index+1}`));
  assert.equal(await client.loadOlder(),false);
});


test("a newer disconnected window during paging keeps its gap cursor and chronological insertion anchors", async () => {
  function slice(first, last) {
    const snapshot = page(last, "succeeded", Array.from({length:last-first+1},(_,index)=>({id:`message-${first+index}`,role:"assistant",content:`消息 ${first+index}`})));
    snapshot.before=first===1?null:first;
    return snapshot;
  }
  let release;
  mockIPC((name,args)=>{
    if(name!=="agent_history")return;
    const older=slice(Math.max(1,args.before-20),args.before-1);
    if(args.before===61 && !release)return new Promise(resolve=>{release=()=>resolve(older);});
    return older;
  });
  const client=agent();client.restore(slice(1,40));client.restore(slice(61,80));
  const loading=client.loadOlder();
  await until(()=>release);
  client.restore(slice(101,120));
  release();await loading;
  assert.equal(client.snapshot().before,101);
  assert.deepEqual(client.snapshot().messages.map(message=>message.id),[
    ...Array.from({length:80},(_,index)=>`message-${index+1}`),
    ...Array.from({length:20},(_,index)=>`message-${index+101}`),
  ]);
  while(client.snapshot().before!==null)await client.loadOlder();
  assert.deepEqual(client.snapshot().messages.map(message=>message.id),Array.from({length:120},(_,index)=>`message-${index+1}`));
  assert.deepEqual(client.snapshot().records.map(record=>record.id),client.snapshot().messages.map(message=>message.id));
});

test("a new turn sends only the last user text and current scope even after a long transcript", async () => {
  const current = page(11, "succeeded");
  const requests = [];
  mockIPC((name, args) => {
    if (name === "agent_start") {
      requests.push(args.request);
      return current.run;
    }
    if (name === "agent_subscribe") args.channel.onmessage(frame(current));
  });
  const client = agent({
    binding: () => ({ configuration, confirmRebind: false, expectedProjectRevision: 1,
      workspaceContext: { action: "auto", chapterId: "selected" } }),
    revision: async () => 2,
  });
  const transcript = {
    ...input,
    messages: [
      { id: "first", role: "user", content: "旧消息".repeat(10000) },
      { id: "private", role: "system", content: "secret" },
      { id: "tool", role: "tool", toolCallId: "old", content: "secret" },
      { ...input.messages[0], metadata: { secret: true } },
    ],
    tools: [{ name: "fake" }], state: { private: true }, context: [{ value: "secret" }],
    forwardedProps: { retryRunId: "forged" }, parentRunId: "old",
  };
  await client.submit(() => { client.run(transcript).subscribe(); }, { action: "analyze" });
  assert.deepEqual(requests[0], {
    configuration, confirmRebind: false, expectedProjectRevision: 2,
    workspaceContext: { action: "analyze", chapterId: "selected" },
    input: { ...input, protocolVersion: "1.0", tools: [], state: {}, context: [], forwardedProps: {} },
  });
});

test("retry sends the failed run identity without replaying the locally displayed prompt", async () => {
  let request;
  const client = agent({ start: async (value) => { request = value; return page().run; } });
  client.restore(page(3, "failed", input.messages));
  mockIPC((name, args) => {
    if (name === "agent_subscribe") args.channel.onmessage(frame(page(4, "succeeded")));
  });
  await client.submit(() => {
    client.run({ ...input, runId: "next" }).subscribe();
  }, {action: "retry"});
  assert.equal(request.input.runId, "next");
  assert.deepEqual(request.input.messages, []);
  assert.deepEqual(request.input.forwardedProps, {retryRunId: "run"});
});

test("compaction and explicit recovery share the frozen request even when both replies are lost", async () => {
  const pending = new PendingAiStarts();
  let revision = 1;
  const calls = [];
  let starts = 0;
  mockIPC((name, args) => {
    calls.push([name, structuredClone(args.request)]);
    if (name === "agent_start") {
      starts++;
      throw new Error("reply lost");
    }
    if (name === "agent_request_status") return starts > 1 ? page().run : null;
    assert.fail(name);
  });
  const client = agent({pending, revision: async () => revision});
  await assert.rejects(client.requests.compact());
  const frozen = pending.get("session");
  assert.equal(frozen.expectedProjectRevision, 1);
  assert.deepEqual(frozen.input.messages, []);
  assert.deepEqual(frozen.input.forwardedProps, {compact: true});
  assert.deepEqual(frozen.workspaceContext, {action:"compact", chapterId:null});
  revision++;
  assert.equal(await client.requests.recover("check"), "missing");
  assert.equal(starts, 1);
  assert.equal(await client.requests.recover("retry"), "accepted");
  assert.equal(pending.hasPending(), false);
  assert.deepEqual(calls.map(([name]) => name), [
    "agent_start", "agent_request_status", "agent_request_status",
    "agent_request_status", "agent_start", "agent_request_status",
  ]);
  for (const [, request] of calls) assert.deepEqual(request, frozen);
});

test("an in-flight request is protected without exposing a premature retry", async () => {
  const pending = new PendingAiStarts();
  const client = agent({ pending });
  const events = [];
  const unsubscribe = pending.subscribe(() => events.push(pending.status("session")));
  let starts = 0;
  mockIPC(() => { starts++; });
  pending.begin({input});
  assert.equal(pending.hasPending(), true);
  assert.equal(await client.requests.recover("retry"), undefined);
  assert.equal(starts, 0);
  pending.unconfirmed({input: {...input, runId: "stale"}});
  assert.equal(pending.status("session"), "sending");
  pending.unconfirmed({input});
  pending.resolve({input}, "accepted");
  pending.acknowledge("session");
  unsubscribe();
  assert.deepEqual(events, ["sending", "unconfirmed", "accepted", undefined]);
});

test("a late status reply cannot retry or clear another pending submission", async () => {
  const pending = new PendingAiStarts();
  const client = agent({ pending });
  pending.begin({input});
  pending.unconfirmed({input});
  let release;
  mockIPC((name) => {
    assert.equal(name, "agent_request_status");
    return new Promise(resolve => { release = resolve; });
  });
  const recovery = client.requests.recover("retry");
  await until(() => release);
  pending.resolve({input});
  pending.begin({input:{...input,runId:"next"}});
  release(null);
  await recovery;
  assert.equal(pending.get("session").input.runId, "next");
  assert.equal(pending.status("session"), "sending");
  pending.resolve(pending.get("session"));
});

test("an older read or another thread cannot roll back a newer projection", () => {
  const received = [];
  const client = agent({onPage: value => received.push(value)});
  const latest = page(9, "succeeded");
  client.restore(latest);
  assert.equal(client.restore(page(7, "running")), null);
  const other = page(10, "running");
  other.session.id = "other";
  assert.equal(client.restore(other), null);
  assert.deepEqual(received, [latest]);
  assert.equal(client.snapshot().run.status, "succeeded");
});

test("a history page from another session cannot fill a gap or replace its cursor", async () => {
  const client = agent();
  const latest = { ...page(9, "succeeded"), before: 3 };
  client.restore(latest);
  const other = page(4, "succeeded", [{ id: "foreign", role: "user", content: "other" }]);
  other.session.id = "other";
  mockIPC(() => other);
  assert.equal(await client.loadOlder(), false);
  assert.equal(client.snapshot(), latest);
});
