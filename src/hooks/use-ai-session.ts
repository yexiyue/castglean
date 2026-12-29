import { useAgUiRuntime } from "@assistant-ui/react-ag-ui";
import { isTauri } from "@tauri-apps/api/core";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAssistantCollaboration } from "@/hooks/use-assistant-collaboration";
import {
  AiRequestError,
  AiSubscriptionError,
  activeRun,
  DesktopTranscriptAgent,
  HOST_RUNTIME_OPTIONS,
  type Intent,
  type MessageAction,
  type ModelBinding,
  PendingAiStarts,
  type Recovery,
} from "@/lib/ai";
import {
  type AgentControl,
  type AgentPage_Serialize as AgentPage,
  commands,
  type SelectionAttributionTarget,
} from "@/lib/bindings";
import { isCancellation } from "@/lib/cancellation";
import { useDesktopSession } from "@/lib/desktop-session";
import { reportFrontendFault } from "@/lib/frontend-log";
import { useWorkspaceReader } from "@/lib/workspace/reader";
import {
  useAssistantSessions,
  waitForAssistantPreferences,
} from "./use-assistant-sessions";
import { useMessageQueue } from "./use-message-queue";

type Options = {
  projectId: string;
  title: string;
  binding: () => ModelBinding | null;
  failureText: string;
  prepareRevision?: () => Promise<number>;
};

/** Host-owned sessions with one AG-UI runtime; no AI SDK projection or transport. */
export function useAiSession({
  projectId,
  title,
  binding,
  failureText,
  prepareRevision,
}: Options) {
  const { readOnly } = useWorkspaceReader();
  const { workspace } = useDesktopSession();
  const [snapshot, setSnapshot] = useState<AgentPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [olderLoading, setOlderLoading] = useState(false);
  const [promptSubmission, setPromptSubmission] = useState(0);
  const [failure, setFailure] = useState<AiRequestError | null>(null);
  const [readFailure, setReadFailure] = useState(false);
  const runtimeSession = useRef<string | null>(null);
  const following = useRef(true);
  const [checkingPending, setCheckingPending] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<"unknown" | "missing">(
    "unknown",
  );
  const [reconnect, setReconnect] = useState<{ sessionId: string }>();
  const latest = useRef({
    binding,
    failureText,
    title,
    prepareRevision,
    readOnly,
  });
  latest.current = { binding, failureText, title, prepareRevision, readOnly };
  const pending = useMemo(() => {
    const state = workspace(projectId);
    if (!(state.agentPendingStarts instanceof PendingAiStarts))
      state.agentPendingStarts = new PendingAiStarts();
    return state.agentPendingStarts as PendingAiStarts;
  }, [workspace, projectId]);
  const reportFailure = useCallback((error: unknown) => {
    setFailure(
      error instanceof AiRequestError
        ? error
        : new AiRequestError(latest.current.failureText, error),
    );
  }, []);
  const reportReadFailure = useCallback(
    (error: unknown) => {
      setReadFailure(true);
      reportFailure(error);
    },
    [reportFailure],
  );
  const {
    selected,
    view,
    inScope,
    remember,
    ensureSession,
    fork,
    adapters,
    navigation,
  } = useAssistantSessions(projectId, readOnly, pending, reportReadFailure);
  const startStatus = useSyncExternalStore(pending.subscribe, () =>
    pending.status(selected.id),
  );
  const received = useRef<(page: AgentPage) => void>(() => {});
  received.current = (page) => {
    if (page.session.id !== view.current.id || !inScope(page.session)) return;
    const state = workspace(projectId);
    const answerKey = `agentAnswers:${page.session.id}`;
    const answerDrafts = state[answerKey] as Record<string, string> | undefined;
    if (answerDrafts) {
      const open = new Set(
        page.interrupts.map((value) => (value as { id: string }).id),
      );
      state[answerKey] = Object.fromEntries(
        Object.entries(answerDrafts).filter(([id]) => open.has(id)),
      );
    }
    setSnapshot(page);
    if (readFailure) setFailure(null);
    setReadFailure(false);
    remember(page.session);
  };
  const agent = useMemo(
    () =>
      new DesktopTranscriptAgent({
        sessionId: selected.id,
        binding: () => latest.current.binding(),
        revision: async () =>
          latest.current.prepareRevision
            ? latest.current.prepareRevision()
            : (latest.current.binding()?.expectedProjectRevision ?? 0),
        failureText: () => latest.current.failureText,
        onPage: (page) => received.current(page),
        onStopError: (error) => {
          if (view.current.id === selected.id) reportFailure(error);
        },
        onResync: () => {
          setTimeout(() => {
            if (view.current.id === selected.id)
              setReconnect({ sessionId: selected.id });
          }, 0);
        },
        pending,
        ensureSession: (text) => ensureSession(text, latest.current.title),
        isCurrent: () =>
          view.current.id === selected.id && !latest.current.readOnly,
      }),
    [selected.id, pending, ensureSession, reportFailure, view],
  );
  const runtime = useAgUiRuntime({
    agent,
    adapters,
    onError: (error) => {
      if (
        error instanceof AiRequestError &&
        error.sessionId &&
        error.sessionId !== view.current.id
      )
        return;
      if (
        view.current.id === selected.id &&
        !(error instanceof AiRequestError) &&
        !isCancellation(error) &&
        !(
          error instanceof Error &&
          "code" in error &&
          error.code === DesktopTranscriptAgent.hostRunError
        )
      )
        reportFrontendFault("assistant_error", error);
      if (error instanceof AiSubscriptionError) reportReadFailure(error);
      else reportFailure(error);
    },
    autoCancelPendingToolCalls: false,
    ...HOST_RUNTIME_OPTIONS,
  });
  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;
  const restoreRuntime = useCallback(
    (page: AgentPage, { sameSession = false } = {}) => {
      following.current = true;
      const thread = runtimeRef.current.thread;
      const displayed = thread.getState().messages;
      if (!sameSession) {
        thread.reset([]);
      } else {
        // resumeRun rejects a locally pending interrupt. Keep the prompt's
        // identity and content while the host reinstates its answer action.
        const last = displayed.at(-1);
        if (
          last?.role === "assistant" &&
          last.status?.type === "requires-action" &&
          last.status.reason === "interrupt"
        ) {
          thread.reset([
            ...displayed.slice(0, -1),
            { ...last, status: { type: "incomplete", reason: "other" } },
          ]);
        }
      }
      if (page.run || page.messages.length > 0) {
        // Rejoin the visible reply by its durable ID so replay updates the
        // existing message and its tool disclosures in place.
        const last = thread.getState().messages.at(-1);
        const parentId =
          sameSession &&
          last?.role === "assistant" &&
          page.records.some(
            (record) => record.id === last.id && record.runId === page.run?.id,
          )
            ? last.id
            : null;
        // The runtime reports replay failures through onError before rejecting.
        return Promise.resolve(thread.resumeRun({ parentId })).catch(() => {});
      }
    },
    [],
  );
  const thread = runtime.thread;
  const threadState = useSyncExternalStore(
    useCallback((listener) => thread.subscribe(listener), [thread]),
    useCallback(() => thread.getState(), [thread]),
    useCallback(() => thread.getState(), [thread]),
  );

  useEffect(() => () => agent.close(), [agent]);

  // A newer read or a session change supersedes the outstanding request.
  // The agent also checks the sequence against frames received during the read.
  const readId = useRef(0);
  const readHistory = useCallback(
    async (sameSession: boolean) => {
      if (readOnly || view.current.id !== selected.id) return;
      const id = ++readId.current;
      const current = () =>
        id === readId.current && view.current.id === selected.id;
      setLoading(true);
      let page: AgentPage | undefined;
      try {
        await waitForAssistantPreferences();
        page = await commands.agentHistory(selected.id, null, 20);
        if (!current() || !inScope(page.session)) return;
        const restored = agent.restore(page);
        if (!restored) return;
        agent.close();
        void restoreRuntime(restored, { sameSession });
      } catch (error) {
        if (!current()) return;
        if (page && !isCancellation(error))
          reportFrontendFault("assistant_error", error);
        reportReadFailure(error);
      } finally {
        if (current()) setLoading(false);
      }
    },
    [
      selected.id,
      agent,
      readOnly,
      inScope,
      reportReadFailure,
      restoreRuntime,
      view,
    ],
  );

  useEffect(() => {
    setSnapshot((current) =>
      current?.session.id === selected.id ? current : null,
    );
    setFailure(null);
    setReadFailure(false);
    setPendingStatus("unknown");
    setCheckingPending(false);
    const thread = runtimeRef.current.thread;
    following.current = true;
    const resyncingCurrentSession =
      runtimeSession.current === selected.id &&
      reconnect?.sessionId === selected.id;
    if (runtimeSession.current !== selected.id) {
      thread.reset([]);
      setOlderLoading(false);
      runtimeSession.current = selected.id;
    }
    if (
      isTauri() &&
      !readOnly &&
      (view.current.known || reconnect?.sessionId === selected.id)
    ) {
      void readHistory(resyncingCurrentSession);
    } else setLoading(false);
    return () => {
      readId.current++;
    };
  }, [selected.id, readOnly, reconnect, readHistory, view]);

  function refresh() {
    return readHistory(readFailure);
  }
  async function loadOlder() {
    setOlderLoading(true);
    try {
      return await agent.loadOlder((page) => {
        if (view.current.id === selected.id)
          return restoreRuntime(page, { sameSession: true });
      });
    } catch (error) {
      if (view.current.id === selected.id) reportReadFailure(error);
      return false;
    } finally {
      if (view.current.id === selected.id) setOlderLoading(false);
    }
  }
  const visible = snapshot?.session.id === selected.id ? snapshot : null;
  const active =
    activeRun(visible?.run) ||
    (runtimeSession.current === selected.id &&
      !following.current &&
      threadState.isRunning);
  const messageQueue = useMessageQueue(
    isTauri() && selected.known && !readOnly ? selected.id : null,
  );
  const queuedRun = messageQueue.queue?.lastStarted;
  const currentRun = visible?.run?.id;
  const joined = useRef<string | null>(null);
  useEffect(() => {
    if (
      queuedRun &&
      queuedRun === messageQueue.queue?.latestRunId &&
      currentRun &&
      currentRun !== queuedRun &&
      !loading &&
      joined.current !== queuedRun
    ) {
      joined.current = queuedRun;
      setReconnect({ sessionId: selected.id });
    }
  }, [
    queuedRun,
    messageQueue.queue?.latestRunId,
    currentRun,
    loading,
    selected.id,
  ]);
  async function submit(append: () => void | Promise<void>, intent?: Intent) {
    if (readOnly) throw new Error("sample_read_only");
    if (intent) setPromptSubmission((count) => count + 1);
    following.current = false;
    setFailure(null);
    try {
      await agent.submit(append, intent);
    } catch (error) {
      if (view.current.id === selected.id) reportFailure(error);
      throw error;
    }
  }
  function appendPrompt(text: string, intent: Intent) {
    return submit(
      () =>
        runtimeRef.current.thread.append({
          role: "user",
          content: [{ type: "text", text }],
        }),
      intent,
    );
  }
  function send(
    text: string,
    action: MessageAction = "message",
    selection?: SelectionAttributionTarget,
  ) {
    return appendPrompt(text, { action, selection });
  }
  async function regenerate() {
    if (readOnly) return;
    // Restore the prompt locally. The host retries from its own run identity.
    await appendPrompt(agent.lastPrompt(), { action: "retry" }).catch(() => {});
  }
  async function controlAgent(target: string | null, action: AgentControl) {
    if (readOnly || visible?.run?.status !== "running") {
      throw new Error("agent_not_running");
    }
    setFailure(null);
    try {
      await commands.agentControl(selected.id, visible.run.id, target, action);
    } catch (error) {
      if (
        view.current.id === selected.id &&
        !(target && action.kind === "stop")
      )
        reportFailure(error);
      throw error;
    }
  }
  const collaboration = useAssistantCollaboration(
    visible,
    controlAgent,
    readOnly,
  );
  async function forkSession(messageId: string) {
    if (readOnly || active) return;
    setFailure(null);
    try {
      await fork(messageId);
    } catch (error) {
      if (view.current.id === selected.id) reportFailure(error);
    }
  }
  async function compactContext() {
    if (readOnly || !visible || active) return;
    setFailure(null);
    try {
      await agent.requests.compact();
      await refresh();
    } catch (error) {
      if (view.current.id === selected.id) {
        reportFailure(error);
      }
    }
  }
  async function recover(action: Recovery) {
    if (
      readOnly ||
      checkingPending ||
      (action !== "check" && pendingStatus !== "missing")
    )
      return;
    setCheckingPending(true);
    try {
      const result = await agent.requests.recover(action);
      if (!result || view.current.id !== selected.id) return;
      if (result === "missing") {
        setPendingStatus("missing");
        return;
      }
      setPendingStatus("unknown");
      // Answer submission clears the runtime's interrupt state before acceptance.
      // Even an abandoned request must restore the host's still-open questions.
      await refresh();
    } catch (error) {
      if (view.current.id === selected.id) {
        setPendingStatus("unknown");
        reportFailure(error);
      }
    } finally {
      if (view.current.id === selected.id) setCheckingPending(false);
    }
  }
  return {
    runtime,
    promptSubmission,
    acceptAnswers: (answer: () => Promise<void>) => submit(answer),
    chat: { error: failure, regenerate },
    snapshot: visible,
    sessionId: selected.id,
    ...navigation,
    active,
    failure,
    readFailure,
    loading,
    olderLoading,
    hasOlder: visible?.before != null,
    send,
    collaboration,
    messageQueue,
    queueBinding: () => latest.current.binding(),
    projectId,
    forkSession,
    compactContext,
    refresh,
    loadOlder,
    stop: async () => {
      try {
        await agent.stop();
      } catch (error) {
        if (view.current.id === selected.id) reportFailure(error);
      }
    },
    pendingStart: startStatus === "sending" || startStatus === "unconfirmed",
    needsStartRecovery: startStatus === "unconfirmed",
    pendingStatus,
    checkingPending,
    recoveredStart:
      startStatus === "accepted" || startStatus === "abandoned"
        ? startStatus
        : undefined,
    acknowledgeRecoveredStart: () => pending.acknowledge(selected.id),
    checkPendingStart: () => recover("check"),
    retryPendingStart: () => recover("retry"),
    stopPendingRecovery: () => recover("abandon"),
  };
}
