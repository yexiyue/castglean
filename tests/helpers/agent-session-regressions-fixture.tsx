import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { mockIPC } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import { SessionInput } from "../../src/components/assistant-ui/input/session-input";
import { AgentWorkspace } from "../../src/components/assistant-ui/thread/agent-workspace";
import { SessionPalette } from "../../src/components/assistant-ui/thread/session-palette";
import { useAiSession } from "../../src/hooks/use-ai-session";
import { DesktopSessionProvider } from "../../src/lib/desktop-session";
import { messages as zh } from "../../src/locales/zh/messages.po";
import { messages as en } from "../../src/locales/en/messages.po";
import { configuration, page } from "./ai-fixtures.mjs";
import { regressionSnapshot } from "./agent-session-regressions.mjs";
import "../../src/index.css";

const fixtureParams = new URLSearchParams(location.search);
const scenario = fixtureParams.get("scenario");
const calls: string[] = [];
const submissions: unknown[] = [];
const question = { id: "question", reason: "human_input", message: "请补充章节范围", responseSchema: { type: "string" } };
const current = page(1, (scenario === "interrupt" || scenario === "casting") ? "waiting_for_input" : scenario === "stop" ? "running" : "succeeded");
current.session.title = "已有会话";
if (fixtureParams.has("olderReadFailure")) current.before = 1;
if (scenario === "paging") {
  current.before = 20;
  for (let i = 31; i >= 20; i--) {
    current.messages.unshift({ id: "q" + i, role: "user", content: "问题 " + i },
      { id: "a" + i, role: "assistant", content: "答复 " + i });
  }
  current.records = current.messages.map(m => ({ ...current.records[0], id: m.id, role: m.role }));
  if (fixtureParams.has("live")) current.run.status = "running";
}
if (scenario === "retry") {
  current.run.status = "failed";
  if (fixtureParams.has("longReply")) {
    current.messages[0].content += "\n\n" + "已读取这一段章节。\n\n".repeat(24);
  }
  current.messages.unshift({ id: "question-message", role: "user", content: "检查分章" });
}
if (scenario === "retry-history") {
  const failure = { ...current.run, id: "earlier-run", status: "failed" };
  current.run.retryOf = failure.id;
  current.messages.unshift(
    { id: "question-message", role: "user", content: "检查分章" },
    { id: "earlier-answer", role: "assistant", content: "正在读取章节。" },
  );
  current.records.unshift({
    ...current.records[0],
    id: "earlier-answer",
    runId: failure.id,
    status: "interrupted",
  });
  current.runs = [failure];
}
if (scenario === "interrupt") current.interrupts = [question];
if (scenario === "casting") {
  current.interrupts = [
    {
      id: "casting-question",
      reason: "casting_audition_approval",
      responseSchema: { type: "object" },
      metadata: {
        castingRunId: current.run.id,
        retry: fixtureParams.has("retryCasting"),
        castingAuditionPlan: {
          items:
            fixtureParams.has("sharedPassage") || fixtureParams.has("longBatch")
              ? (fixtureParams.has("longBatch")
                  ? Array.from({ length: 32 }, (_, index) => "朗读角色" + (index + 1))
                  : ["甲", "乙"]
                ).map((targetName, index) => ({
                  id: "choice-" + index,
                  targetName,
                  text: "潮声穿过夜色，".repeat(15),
                  resource: "Ready",
                  source: {
                    kind: "directory",
                    label: targetName + "声线",
                    backend: "qwen",
                    model: "clone",
                    device: "Cpu",
                  },
                }))
              : [
                  {
                    id: "one",
                    targetName: "甲",
                    text: "原文甲",
                    resource: "Ready",
                    source: {
                      kind: "directory",
                      label: "甲声线",
                      backend: "qwen",
                      model: "clone",
                      device: "Cpu",
                    },
                  },
                  {
                    id: "two",
                    targetName: "乙",
                    text: "原文乙",
                    resource: "Ready",
                    source: {
                      kind: "design",
                      engine: "designer",
                      description: "清亮的声音",
                      device: "Metal",
                    },
                  },
                  {
                    id: "three",
                    targetName: "丙",
                    text: "原文丙",
                    resource: { Missing: { missing_bytes: 2048 } },
                    source: { kind: "design", engine: "missing", description: "低沉的声音", device: "Metal" },
                  },
                ],
        },
      },
    },
  ];
}

current.run.workspaceContext = {action: scenario === "casting" ? "cast" : scenario === "stop" ? "analyze" : "auto", chapterId: null};
current.runs.push(current.run);
let channel: { onmessage: (value: unknown) => void } | undefined;
let failNextSubscription = false;
function snapshot(restore = true) {
  const snapshot = regressionSnapshot(current, restore);
  if (current.run.status === "failed")
    snapshot.events.splice(-1, 1, { type: "RUN_ERROR", message: "task_failed" });
  return snapshot;
}
Object.assign(window, {
  isTauri: true,
  agentRegression: {
    calls,
    submissions,
    failNextSubscription() {
      failNextSubscription = true;
    },
    finishRetry(
      status: "failed" | "succeeded" | "waiting_for_input",
      { resync = false } = {},
    ) {
      current.run.status = status;
      if (status === "waiting_for_input") {
        current.interrupts = [question];
        current.messages.push({ id: "pending-answer", role: "assistant", content: "" });
        current.records.push({ ...current.records[0], id: "pending-answer", runId: current.run.id });
      }
      current.session.sequence += resync ? 2 : 1;
      channel!.onmessage(
        resync
          ? { type: "reset", cursor: current.session.sequence }
          : snapshot(false),
      );
    },
    finishCancellation() {
      current.run.status = "cancelled";
      current.session.sequence++;
      channel!.onmessage(snapshot(false));
    },
  },
});
mockIPC((command, args) => {
  calls.push(command);
  switch (command) {
    case "subscribe_model_resources": {
      const onEvent = args!.onEvent as { onmessage: (event: unknown) => void };
      const refreshed = calls.filter(c=>c==="subscribe_model_resources").length > 1;
      const designModel = (id:string,name:string,ready:boolean,text_max_chars:number) => {
        const resource = ready ? "Ready" : {Missing:{missing_bytes:1000}};
        const devices = ["Metal"];
        return {purpose:"design", backend:"design", model:id,name,resource,available_devices:devices,
          design:{id,name,ready,resource,devices,text_max_chars,missing_bytes:ready ? 0 : 1000,
            reuses_synthesis_model:false,description_max_chars:null,description_max_bytes:1000,forbid_parentheses:false}};
      };
      const entries = [
        {purpose:"speech",design:null,backend:"qwen", model:"clone", name:"Qwen 3", resource:"Ready", available_devices:["Cpu"]},
        designModel("designer","音色设计",true,fixtureParams.has("shorterDesignLimit") && refreshed ? 10 : 120),
        designModel("missing","本地设计",refreshed,100),
      ];
      if (fixtureParams.has("holdModelList")) {
        return new Promise((resolve) => {
          Object.assign(window.agentRegression, { deliverModels() {
            onEvent.onmessage({type:"snapshot",entries,updates:[]});
            resolve(1);
          }});
        });
      }
      onEvent.onmessage({type:"snapshot",entries,updates:[]});
      Object.assign(window.agentRegression, {removeModel(){
        onEvent.onmessage({type:"update",update:{backend:"qwen",model:"clone", task_id:1,sequence:1,state:{Missing:{missing_bytes:2048}}}});
      }});
      return 1;
    }
    case "unsubscribe_model_resources": return;
    case "agent_queue": return { revision: 0, items: [], paused: false, lastStarted: null, latestRunId: current.run.id };
    case "agent_remember_model": return null;
    case "agent_sessions": return { sessions: [current.session], before: null };
    case "agent_history":
      if (scenario === "paging" && args?.before === 20) {
        return page(1, current.run.status, [
          { id: "q1", role: "user", content: "最早的问题" },
          { id: "a1", role: "assistant", content: "最早的答复" },
        ]);
      }
      if (fixtureParams.has("olderReadFailure") && args?.before != null) throw "storage_failed";
      return structuredClone(current);
    case "agent_subscribe":
      if (failNextSubscription) {
        failNextSubscription = false;
        throw "storage_failed";
      }
      channel = args!.channel as typeof channel;
      if (fixtureParams.has("holdAcceptedApproval") && submissions.length) {
        Object.assign(window.agentRegression, { deliverApproval: () => channel!.onmessage(snapshot()) });
        return;
      }
      channel!.onmessage(snapshot());
      return;
    case "agent_acknowledge": case "agent_unsubscribe": return;
    case "agent_start":
      submissions.push(args);
      if (fixtureParams.has("holdApproval")) {
        return new Promise((_, reject) => {
          Object.assign(window.agentRegression, { loseReply: () => reject("storage_failed") });
        });
      }
      if (fixtureParams.has("olderReadFailure")) {
        current.interrupts = [];
        current.run.status = "running";
        current.session.sequence++;
        return structuredClone(current.run);
      }
      if (scenario === "retry" || fixtureParams.has("holdAcceptedApproval")) {
        current.interrupts = [];
        current.run.retryOf = current.run.id;
        current.run.id = (args!.request as { input: { runId: string } }).input.runId;
        current.run.status = "running";
        current.session.sequence++;
        return structuredClone(current.run);
      }
      throw "storage_failed";
    case "agent_request_status": return null;
    case "agent_cancel":
      current.run.status = "cancelling";
      current.session.sequence++;
      channel!.onmessage(snapshot(false));
      return current.run;
    default: throw new Error(`Unexpected IPC: ${command}`);
  }
}, { shouldMockEvents: true });
const locale = fixtureParams.get("locale") === "en" ? "en" : "zh";
document.documentElement.classList.toggle("dark", fixtureParams.get("theme") === "dark");
i18n.load(locale, locale === "en" ? en : zh);
i18n.activate(locale);
function Harness() {
  const ai = useAiSession({ projectId: "project", title: "新会话", binding: () => ({ configuration, confirmRebind: false, expectedProjectRevision: 1 }), failureText: "请求失败" });
  return <main className="flex h-screen flex-col">
    <SessionPalette ai={ai} />
    <output aria-label="当前会话">{ai.sessionId}</output>
    <AgentWorkspace
      key={ai.sessionId}
      ai={ai}
      projectId="project"
      retryDisabled={fixtureParams.has("blockedApproval")}
      composer={<SessionInput
        label="消息输入"
        placeholder=""
        value=""
        onChange={() => {}}
        disabled={false}
        active={ai.active}
        stopping={ai.snapshot?.run?.status === "cancelling"}
        onSend={ai.send}
        onStop={ai.stop}
      />}
    />
  </main>;
}
const rootRoute = createRootRoute({ component: () => <DesktopSessionProvider><I18nProvider i18n={i18n}><Harness /></I18nProvider></DesktopSessionProvider> });
const router = createRouter({ routeTree: rootRoute, history: createMemoryHistory({ initialEntries: ["/"] }) });
createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
