import { useMessageQueue } from "./use-message-queue";
import { useAssistantCollaboration } from "@/hooks/use-assistant-collaboration";
import type { Message } from "@ag-ui/core";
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
import {
  type AgentStart,
  AiRequestError,
  AiSubscriptionError,
  activeRun,
  DesktopTranscriptAgent,
  HOST_RUNTIME_OPTIONS,
  type ModelBinding,
  PendingAiStarts,
} from "@/lib/ai";
import {
  type AgentControl,
  type AgentPage_Serialize as AgentPage,
  commands,
  type SelectionAttributionTarget,
  type SessionCursor,
  type SessionInfo,
} from "@/lib/bindings";
import { useDesktopSession, useWorkspaceState } from "@/lib/desktop-session";
import { useWorkspaceReader } from "@/lib/workspace/reader";

type Selection = { scope: string; id: string; known: boolean };
type Options = {
  projectId: string;
  taskKind: string;
  chapterId?: string | null;
  title: string;
  binding: () => ModelBinding | null;
  failureText: string;
  prepareRevision?: () => Promise<number>;
};

/** Host-owned sessions with one AG-UI runtime; no AI SDK projection or transport. */
export function useAiSession({
  projectId,
  taskKind,
  chapterId = null,
  title,
  binding,
  failureText,
  prepareRevision,
}: Options) {
  const { readOnly } = useWorkspaceReader();
  const { workspace } = useDesktopSession();
  const scope = JSON.stringify([projectId, taskKind, chapterId]);
  const discoverExisting = useRef(
    !(`agentSession:${scope}` in workspace(projectId)),
  );
  const initial = useMemo<Selection>(
    () =>
      (workspace(projectId)[`agentSession:${scope}`] as Selection) ?? {
        scope,
        id: crypto.randomUUID(),
        known: false,
      },
    [scope, workspace, projectId],
  );
  const [selection, setSelection] = useWorkspaceState<Selection>(
    projectId,
    `agentSession:${scope}`,
    initial,
  );
  const selected = selection.scope === scope ? selection : initial;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [snapshot, setSnapshot] = useState<AgentPage | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [sessionCursor, setSessionCursor] = useState<SessionCursor | null>(
    null,
  );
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
  const [answerVisit, setAnswerVisit] = useState<{session:string} | null>(null);
  const [reconnect, setReconnect] = useState<{ sessionId: string }>();
  const [, updatePending] = useState(0);
  const latest = useRef({
    binding,
    failureText,
    title,
    prepareRevision,
    readOnly,
  });
  latest.current = { binding, failureText, title, prepareRevision, readOnly };
  const view = useRef(selected.id);
  view.current = selected.id;
  const pending = useMemo(() => {
    const state = workspace(projectId);
    if (!(state.agentPendingStarts instanceof PendingAiStarts))
      state.agentPendingStarts = new PendingAiStarts();
    return state.agentPendingStarts as PendingAiStarts;
  }, [workspace, projectId]);
  const inScope = useCallback(
    (session: SessionInfo) =>
      session.projectId === projectId &&
      session.taskKind === taskKind &&
      (session.chapterId ?? null) === chapterId,
    [projectId, taskKind, chapterId],
  );
  const received = useRef<(page: AgentPage) => void>(() => {});
  received.current = (page) => {
    if (page.session.id !== view.current || !inScope(page.session)) return;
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
    setSelection((current) =>
      current.id === page.session.id && !current.known
        ? { ...current, known: true }
        : current,
    );
    setSessions((current) =>
      current.some((session) => session.id === page.session.id)
        ? current.map((session) =>
            session.id === page.session.id ? page.session : session,
          )
        : [page.session, ...current],
    );
  };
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
          if (view.current === selected.id) reportFailure(error);
        },
        onResync: () => {
          setTimeout(() => {
            if (view.current === selected.id)
              setReconnect({ sessionId: selected.id });
          }, 0);
        },
        pending,
        ensureSession: async (text) => {
          if (latest.current.readOnly) throw new Error("sample_read_only");
          if (!agent.snapshot()) {
            const created = await commands.agentSessionCreate({
              id: selected.id,
              projectId,
              taskKind,
              chapterId,
              title:
                [...text.replace(/\s+/g, " ").trim()].slice(0, 80).join("") ||
                latest.current.title,
            });
            if (view.current === selected.id) {
              setSelection((current) => ({ ...current, known: true }));
              setSessions((current) =>
                current.some((session) => session.id === created.id)
                  ? current
                  : [created, ...current],
              );
            }
          }
        },
        start: (request) =>
          taskKind === "chapter_analysis"
            ? commands.chapterAnalysisStart(request)
            : commands.agentStart(request),
      }),
    [
      selected.id,
      projectId,
      taskKind,
      chapterId,
      pending,
      setSelection,
      reportFailure,
    ],
  );
  // The thread-list adapter must be referentially stable between renders:
  // the runtime treats a changed `threads` array as new data and notifies,
  // which would otherwise loop with every render.
  const threadListAdapter = useMemo(
    () => ({
      threadId: selected.id,
      threads: sessions.map((session) => ({
        id: session.id,
        title: session.title,
        status: "regular" as const,
      })),
      onSwitchToThread: async (id: string) => {
        if (sessions.some((session) => session.id === id))
          setSelection({ scope, id, known: true });
        // History arrives through the restore effect after the switch; the
        // empty result matches the `thread.reset([])` the switch performs.
        return { messages: [] };
      },
      onSwitchToNewThread: async () => {
        setSelection({ scope, id: crypto.randomUUID(), known: false });
      },
    }),
    [selected.id, sessions, scope, setSelection],
  );
  const adapters = useMemo(
    () => ({ threadList: threadListAdapter }),
    [threadListAdapter],
  );
  const runtime = useAgUiRuntime({
    agent,
    adapters,
    onError: (error) => {
      if (
        error instanceof AiRequestError &&
        error.sessionId &&
        error.sessionId !== view.current
      )
        return;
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
        if (last?.role === "assistant" && last.status?.type === "requires-action" &&
            last.status.reason === "interrupt") {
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
          sameSession && last?.role === "assistant" &&
          page.records.some(record => record.id === last.id && record.runId === page.run?.id)
            ? last.id
            : null;
        // The runtime reports replay failures through onError before rejecting.
        return Promise.resolve(thread.resumeRun({ parentId })).catch(
          () => {},
        );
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

  useEffect(() => {
    setSelection((current) => (current.scope === scope ? current : initial));
    if (!isTauri() || readOnly) return;
    let mounted = true;
    void commands
      .agentSessions(projectId, taskKind, chapterId, null)
      .then((page) => {
        if (!mounted) return;
        setSessions(page.sessions);
        setSessionCursor(page.before);
        if (
          discoverExisting.current &&
          !selectedRef.current.known &&
          !pending.get(selectedRef.current.id) &&
          page.sessions[0]
        )
          setSelection({ scope, id: page.sessions[0].id, known: true });
        discoverExisting.current = false;
      })
      .catch((error) => {
        if (mounted) reportReadFailure(error);
      });
    return () => {
      mounted = false;
    };
    // Session discovery runs once per project scope. An explicit new session stays empty.
  }, [
    projectId,
    taskKind,
    chapterId,
    scope,
    readOnly,
    pending,
    reportReadFailure,
    initial,
    setSelection,
  ]);

  useEffect(() => () => agent.close(), [agent]);

  useEffect(() => {
    let mounted = true;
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
      (selectedRef.current.known || reconnect?.sessionId === selected.id)
    ) {
      setLoading(true);
      void commands
        .agentHistory(selected.id, null, 20)
        .then((page) => {
          if (!mounted) return;
          agent.close();
          agent.restore(page);
          restoreRuntime(page, {
            sameSession: resyncingCurrentSession,
          });
        })
        .catch((error) => {
          if (mounted) reportReadFailure(error);
        })
        .finally(() => {
          if (mounted) setLoading(false);
        });
    } else setLoading(false);
    return () => {
      mounted = false;
    };
  }, [
    agent,
    selected.id,
    readOnly,
    reconnect,
    reportReadFailure,
    restoreRuntime,
  ]);

  async function refresh() {
    if (readOnly) return;
    void messageQueue.reload();
    setLoading(true);
    try {
      const page = await commands.agentHistory(selected.id, null, 20);
      if (view.current !== selected.id) return;
      agent.close();
      agent.restore(page);
      restoreRuntime(page, { sameSession: readFailure });
    } catch (error) {
      if (view.current === selected.id) reportReadFailure(error);
    } finally {
      if (view.current === selected.id) setLoading(false);
    }
  }
  async function loadOlder() {
    setOlderLoading(true);
    try {
      return await agent.loadOlder(page => {
        if (view.current === selected.id) return restoreRuntime(page, { sameSession: true });
      });
    } catch (error) {
      if (view.current === selected.id) reportReadFailure(error);
      return false;
    } finally {
      if (view.current === selected.id) setOlderLoading(false);
    }
  }
  const visible = snapshot?.session.id === selected.id ? snapshot : null;
  const active =
    activeRun(visible?.run) ||
    (runtimeSession.current === selected.id &&
      !following.current &&
      threadState.isRunning);
  const messageQueue = useMessageQueue(
    projectId,
    taskKind === "project_assistant" && isTauri() && selected.known && !readOnly ? selected.id : null,
  );
  const { reload: reloadQueue } = messageQueue;
  useEffect(() => {
    if (reconnect?.sessionId === selected.id) void reloadQueue();
  }, [reconnect, selected.id, reloadQueue]);
  const queuedRun = messageQueue.queue?.lastStarted;
  const latestQueueRun = messageQueue.queue?.latestRunId;
  const joined = useRef<string | null>(null);
  useEffect(() => {
    if (!visible || !queuedRun || loading) return;
    // A manual run may start before the queue changes again. The transcript
    // can already contain the finished queued run named by the cached queue.
    if (visible.run?.id === queuedRun || visible.runs.some(run => run.id === queuedRun)) {
      joined.current = queuedRun;
    } else if (queuedRun === latestQueueRun && joined.current !== queuedRun) {
      joined.current = queuedRun;
      setReconnect({ sessionId: selected.id });
    }
  }, [queuedRun, latestQueueRun, visible, loading, selected.id]);
  async function send(
    text: string,
    action: boolean | "cast" | "listen" = false,
    selection?: SelectionAttributionTarget,
  ) {
    if (readOnly) throw new Error("sample_read_only");
    setPromptSubmission(count => count + 1);
    following.current = false;
    setFailure(null);
    agent.setIntent(
      typeof action === "string" ? action : action ? "analyze" : "message",
      selection,
    );
    try {
      await agent.submit(() =>
        runtimeRef.current.thread.append({
          role: "user",
          content: [{ type: "text", text }],
        }),
      );
    } catch (error) {
      if (view.current === selected.id) reportFailure(error);
      throw error;
    }
  }
  async function controlAgent(target: string | null, action: AgentControl) {
    if (readOnly || visible?.run?.status !== "running") {
      throw new Error("agent_not_running");
    }
    setFailure(null);
    try {
      await commands.agentControl(selected.id, visible.run.id, target, action);
    } catch (error) {
      if (view.current === selected.id && !(target && action.kind === "stop")) reportFailure(error);
      throw error;
    }
  }
  const collaboration = useAssistantCollaboration(
    visible,
    controlAgent,
    readOnly,
  );
  async function forkSession(messageId: string) {
    if (readOnly || active || taskKind !== "project_assistant") return;
    setFailure(null);
    try {
      const branch = await commands.agentFork(selected.id, messageId);
      if (selectedRef.current.scope !== scope) return;
      setSessions((current) => [
        branch,
        ...current.filter((item) => item.id !== branch.id),
      ]);
      if (view.current === selected.id)
        setSelection({ scope, id: branch.id, known: true });
    } catch (error) {
      if (view.current === selected.id) reportFailure(error);
    }
  }
  async function compactContext() {
    const binding = latest.current.binding();
    if (
      readOnly ||
      taskKind !== "project_assistant" ||
      !visible ||
      active ||
      !binding
    )
      return;
    setFailure(null);
    try {
      const request: AgentStart = {
        ...binding,
        expectedProjectRevision: await (latest.current.prepareRevision?.() ??
          Promise.resolve(binding.expectedProjectRevision)),
        workspaceContext: { action: "compact", chapterId: null },
        input: {
          threadId: selected.id,
          runId: crypto.randomUUID(),
          state: {},
          messages: [],
          tools: [],
          context: [],
          forwardedProps: { compact: true },
          protocolVersion: "1.0",
        },
      };
      if (view.current !== selected.id) return;
      if (!pending.begin(request))
        throw new AiRequestError(latest.current.failureText, "busy");
      try {
        await commands.agentStart(request);
      } catch (error) {
        if (!(await commands.agentRequestStatus(request).catch(() => null)))
          throw error;
      }
      pending.resolve(request);
      if (view.current === selected.id) await refresh();
    } catch (error) {
      if (view.current === selected.id) {
        updatePending((value) => value + 1);
        reportFailure(error);
      }
    }
  }
  async function regenerate() {
    if (readOnly) return;
    setPromptSubmission(count => count + 1);
    following.current = false;
    setFailure(null);
    agent.setIntent("retry");
    const last = [...(agent.snapshot()?.messages ?? [])]
      .reverse()
      .find((value) => (value as Message).role === "user") as
      | Message
      | undefined;
    try {
      await agent.submit(() =>
        runtimeRef.current.thread.append({
          role: "user",
          content: [
            {
              type: "text",
              text:
                last?.role === "user" && typeof last.content === "string"
                  ? last.content
                  : "",
            },
          ],
        }),
      );
    } catch (error) {
      if (view.current === selected.id) reportFailure(error);
    }
  }
  async function recover(retry: boolean, abandon = false) {
    const request = pending.get(selected.id);
    if (!request) return;
    setCheckingPending(true);
    try {
      const accepted = await commands.agentRequestStatus(request);
      if (view.current !== selected.id) return;
      if (!accepted && !retry && !abandon) {
        setPendingStatus("missing");
        return;
      }
      if (!accepted && retry) {
        if (pendingStatus !== "missing") return;
        await (taskKind === "chapter_analysis"
          ? commands.chapterAnalysisStart(request)
          : commands.agentStart(request));
      }
      pending.resolve(request);
      pending.markRecovered(
        selected.id,
        accepted || retry ? "accepted" : "abandoned",
      );
      setPendingStatus("unknown");
      updatePending((value) => value + 1);
      // Answer submission clears the runtime's interrupt state before acceptance.
      // Even an abandoned request must restore the host's still-open questions.
      await refresh();
    } catch (error) {
      if (view.current === selected.id) {
        setPendingStatus("unknown");
        reportFailure(error);
      }
    } finally {
      if (view.current === selected.id) setCheckingPending(false);
    }
  }
  return {
    runtime,
    promptSubmission,
    acceptAnswers: async (submit: () => Promise<void>) => {
      if (readOnly) throw new Error("sample_read_only");
      following.current = false;
      setFailure(null);
      agent.setIntent("message");
      try {
        await agent.submit(submit);
      } catch (error) {
        if (view.current === selected.id) reportFailure(error);
        throw error;
      }
    },
    chat: { error: failure, regenerate },
    snapshot: visible,
    sessionId: selected.id,
    sessions,
    active,
    failure,
    readFailure,
    loading,
    olderLoading,
    hasOlder: visible?.before != null,
    hasMoreSessions: sessionCursor != null,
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
        if (view.current === selected.id) reportFailure(error);
      }
    },
    newSession: () =>
      setSelection({ scope, id: crypto.randomUUID(), known: false }),
    answerVisit,
    selectSession: (id: string, revealAnswer = false) => {
      if (revealAnswer) setAnswerVisit({session:id});
      setSelection({ scope, id, known: true });
    },
    loadSessions: async () => {
      if (!sessionCursor) return;
      try {
        const page = await commands.agentSessions(
          projectId,
          taskKind,
          chapterId,
          sessionCursor,
        );
        if (view.current !== selected.id) return;
        setSessionCursor(page.before);
        setSessions((current) => [
          ...current,
          ...page.sessions.filter(
            (session) => !current.some((old) => old.id === session.id),
          ),
        ]);
      } catch (error) {
        if (view.current === selected.id) reportReadFailure(error);
      }
    },
    pendingStart: !!pending.get(selected.id),
    pendingStatus,
    checkingPending,
    recoveredStart: pending.wasRecovered(selected.id),
    acknowledgeRecoveredStart: () => {
      pending.acknowledge(selected.id);
      updatePending((value) => value + 1);
    },
    checkPendingStart: () => recover(false),
    retryPendingStart: () => recover(true),
    stopPendingRecovery: () =>
      pendingStatus === "missing" ? recover(false, true) : Promise.resolve(),
  };
}
