import type { Interrupt, Message } from "@ag-ui/core";
import {
  ActionBarMorePrimitive,
  AssistantRuntimeProvider,
  AuiConfig,
  defineToolkit,
  Tools,
  useAuiState,
} from "@assistant-ui/react";
import { useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import {
  ActivityGroup,
  ReplyActivityStatus,
  type ToolCallPart,
} from "@/components/assistant-ui/elements/activity-group";
import { ReplyActivityProvider } from "@/components/assistant-ui/elements/live-activity";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
import { SubagentPanel, SubagentDirectoryButton, TranscriptTaskLink } from "./subagent-panel";
import { taskLabel } from "@/components/assistant-ui/utils/task";
import {
  Thread,
  ThreadAssistantMessage,
  type ThreadGroupPart,
} from "@/components/assistant-ui/elements/thread.aui";
import { AgentQuestionGroup } from "@/components/assistant-ui/tools/agent-question-group";
import { AgentResult } from "@/components/assistant-ui/tools/agent-result";
import {
  AgentToolUI,
  DelegatedAnalysisTool,
  ListenToChapterTool,
  SelectionAttributionTool,
  SplitProposalTool,
  useAgentToolPresentation,
} from "@/components/assistant-ui/tools/agent-tool-ui";
import { CastingPlan } from "@/components/assistant-ui/tools/casting-plan";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import {
  DomainToolResult,
  domainToolNames,
} from "@/components/assistant-ui/tools/domain-tool-card";
import {
  DomainToolContext,
  type DomainToolContextValue,
  DomainToolProvider,
  type WorkspaceDomainContext,
} from "@/components/assistant-ui/tools/domain-tool-context";
import { ChapterAudioResult } from "@/components/assistant-ui/tools/result-surfaces/chapter-audio-result";
import {
  StartRecovered,
  StartRecovery,
} from "@/components/assistant-ui/tools/start-recovery";
import {
  ChatBranchIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { TaskArtifacts } from "./task-artifacts";
import { SessionPlan } from "./session-plan";
import { activeRun } from "@/lib/ai";
import type { CastingProgress, RunStatus } from "@/lib/bindings";
import {
  activityState,
  completedTurnSummaryStart,
} from "@/components/assistant-ui/utils/activity";
import type { useAiSession } from "@/hooks/use-ai-session";

const toolConfig = AuiConfig({
  tools: Tools({
    toolkit: defineToolkit({
      suggest_selection_attribution: {
        type: "backend",
        render: SelectionAttributionTool,
        display: "standalone",
      },
      finish_splitting: {
        type: "backend",
        render: SplitProposalTool,
        display: "standalone",
      },
      listen_to_chapter: {
        type: "backend",
        render: ListenToChapterTool,
        display: "standalone",
      },
      analyze_chapter: {
        type: "backend",
        render: DelegatedAnalysisTool,
        display: "standalone",
      },
    }),
  }),
});

type Ai = ReturnType<typeof useAiSession>;

type WorkspaceValue = {
  castingPlans: ReturnType<typeof castingPlans>;
  ai: Ai;
  projectId: string;
  retryDisabled?: boolean;
  chapterTitle?: (chapterId: string) => string | undefined;
};

/**
 * Thread slot components take no props, so live session state reaches them
 * through this context instead of prop drilling.
 */
const AgentWorkspaceContext = createContext<WorkspaceValue | null>(null);

function useWorkspace(): WorkspaceValue {
  const value = useContext(AgentWorkspaceContext);
  if (!value) throw new Error("AgentWorkspaceContext is missing");
  return value;
}

type Props = {
  ai: Ai;
  projectId: string;
  /** Bump to revalidate mutable adoption state after workspace returns. */
  resultVersion?: string;
  retryDisabled?: boolean;
  onReview?: DomainToolContextValue["onReview"];
  /** Domain registries and callbacks the in-card result surfaces call. */
  domain?: WorkspaceDomainContext;
  chapterTitle?: (chapterId: string) => string | undefined;
  /** Empty-thread content (guidance, quick actions) replacing the default welcome. */
  welcome?: ReactNode;
  composer?: ReactNode;
};

/**
 * Mount layer for one AG-UI agent conversation: runtime provider and
 * assistant-ui Thread. Message rendering — tool cards,
 * reasoning and results — lives in the Thread and its tool slots; this
 * module wires host state and the host composer into the thread.
 */
export function AgentWorkspace({
  ai,
  projectId,
  resultVersion,
  retryDisabled,
  onReview,
  domain,
  chapterTitle,
  welcome,
  composer,
}: Props) {
  const plans = useMemo(() => castingPlans(ai.snapshot), [ai.snapshot]);
  const workspace = useMemo<WorkspaceValue>(
    () => ({
      ai,
      castingPlans: plans,
      projectId,
      retryDisabled,
      chapterTitle,
    }),
    [ai, plans, projectId, retryDisabled, chapterTitle],
  );
  const toolContext: DomainToolContextValue = useMemo(
    () => ({ projectId, version: resultVersion, onReview, ...domain }),
    [projectId, resultVersion, onReview, domain],
  );
  return (
    <AssistantRuntimeProvider runtime={ai.runtime} config={toolConfig}>
      <AgentWorkspaceContext.Provider value={workspace}>
        <DomainToolProvider value={toolContext}>
          <SubagentPanel key={ai.sessionId} ai={ai}>
            <Thread
              autoFocus={false}
              replaying={ai.loading || ai.olderLoading}
              promptSubmission={ai.promptSubmission}
              composer={composer && <><div className="flex flex-wrap items-center gap-1 empty:hidden"><SessionPlan items={ai.snapshot?.plan} /><SubagentDirectoryButton /></div>{composer}</>}
              components={{
                ToolFallback: AgentToolUI,
                ActivityGroup: WorkspaceActivityGroup,
                AssistantMessage: AssistantMessageWithResults,
                EarlierLoader: ThreadEarlierLoader,
                Trailing: ThreadTrailing,
                Composer: null,
                ...(welcome !== undefined ? { Welcome: welcome } : {}),
              }}
            />
          </SubagentPanel>
        </DomainToolProvider>
      </AgentWorkspaceContext.Provider>
    </AssistantRuntimeProvider>
  );
}

function activityResult(part: ToolCallPart) {
  return domainToolNames.includes(part.toolName) ? (
    <DomainToolResult result={part.result} isError={part.isError} />
  ) : null;
}

function WorkspaceActivityGroup({
  group,
  hideSteps,
}: {
  group: ThreadGroupPart;
  hideSteps?: boolean;
}) {
  const present = useAgentToolPresentation();
  const recordId = useAuiState(s => s.message.id);
  return (
    <ActivityGroup
      indices={group.indices}
      hideSteps={hideSteps}
      present={present}
      taskRow={(part, liveLabel) => (
        <TranscriptTaskLink recordId={recordId} taskId={part.toolCallId}
          fallback={taskLabel(part.toolName, part.args)} liveLabel={liveLabel} controls />
      )}
      result={activityResult}
    />
  );
}

function AssistantMessageWithResults() {
  const { ai, projectId, chapterTitle, castingPlans: plans } = useWorkspace();
  const { t } = useLingui();
  const [forking, setForking] = useState(false);
  const id = useAuiState((state) => state.message.id);
  const domain = useContext(DomainToolContext);
  const page = ai.snapshot;
  const record = page?.records.find((row) => row.id === id);
  const run = page?.runs.find((item) => item.id === record?.runId);
  const runReply =
    run &&
    page?.records
      .filter((row) => row.role === "assistant" && row.runId === run.id)
      .at(-1)?.id === id;
  const hostRunning =
    run && page
      ? Boolean(runReply && page.run?.id === run.id && activeRun(page.run))
      : undefined;
  const pastFailure =
    run &&
    run.id !== page?.run?.id &&
    record?.status === "interrupted" &&
    (run.status === "failed" || run.status === "interrupted");
  const context = run?.workspaceContext;
  const toolResults = new Set(
    Object.values(record?.tools ?? {}).map((item) => item.id),
  );
  const results =
    record?.results.filter(
      (item) =>
        item.kind !== "chapter_split_proposal" || !toolResults.has(item.id),
    ) ?? [];
  const progress =
    run &&
    runReply &&
    (context?.action === "listen" || context?.action === "analyze") &&
    !results.some((item) =>
      ["chapter_analysis", "chapter_audio"].includes(item.kind),
    );
  const succeeded =
    runReply && run.status === "succeeded" && record?.status === "complete";
  const hasResult = Boolean(
    record?.results.length ||
      toolResults.size ||
      plans.some((plan) => plan.anchor === id),
  );
  const summaryStart = useAuiState((s) =>
    succeeded
      ? completedTurnSummaryStart(
          s.message.parts,
          (name) => Boolean(s.tools.toolUIs?.[name]?.[0]?.standalone),
          hasResult || s.message.parts.some(
            (part) => part.type === "tool-call" &&
              part.toolName === "suggest_selection_attribution" && part.result != null,
          ),
        )
      : undefined,
  );
  const failed = useAuiState((s) =>
    summaryStart === undefined
      ? 0
      : s.message.parts.filter(
          (part) =>
            part.type === "tool-call" && activityState(part) === "failed",
        ).length,
  );
  const taskProgress = progress && (
    <ChapterAnalysisTask
      inline
      runId={run.id}
      sequence={page?.session.sequence}
      runStatus={run.status}
      chapterTitle={
        context?.chapterId ? chapterTitle?.(context.chapterId) : undefined
      }
    />
  );
  return (
    <ReplyActivityProvider hostRunning={hostRunning} progress={taskProgress}>
      <ThreadAssistantMessage
        showRuntimeError={false}
        turn={{ summaryStart, elapsedSeconds: run?.elapsedSeconds, failed }}
        activityFooter={
          summaryStart === undefined ? <ReplyActivityStatus startedAtSeconds={run?.startedAtSeconds} /> : taskProgress
        }
        showIndicator={false}
        moreActions={
          record?.forkable && !ai.active ? (
            <ActionBarMorePrimitive.Item
              disabled={forking}
              className="flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none hover:bg-accent focus:bg-accent"
              onClick={() => {
                setForking(true);
                void ai.forkSession(id).finally(() => setForking(false));
              }}
            >
              <ChatBranchIcon className="size-4" />
              {t`从此回复分叉会话`}
            </ActionBarMorePrimitive.Item>
          ) : null
        }
        artifacts={
          <>
            {pastFailure && (
              <p className="text-xs text-muted-foreground">
                {t`此尝试未完成，已有内容保留。`}
              </p>
            )}
            {plans
              .filter((plan) => plan.anchor === id)
              .map((plan) => (
                <CastingPlanInWorkspace key={plan.key} plan={plan} />
              ))}
            {succeeded && record?.subagents?.map(task => {
              const childResults = task.results?.filter(ref => !results.some(other => other.id === ref.id && other.kind === ref.kind));
              return childResults?.length ? <div key={task.id} className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <span>{task.title}</span><TaskArtifacts results={childResults} chapterId={context?.chapterId} />
              </div> : null;
            })}
            {results.map((item) =>
              item.kind === "chapter_audio" && context?.chapterId ? (
                <ChapterAudioResult
                  key={item.id}
                  projectId={projectId}
                  chapterId={context.chapterId}
                  runId={item.id}
                />
              ) : (
                <AgentResult
                  key={item.id}
                  projectId={projectId}
                  reference={item}
                  version={domain?.version}
                  onReview={domain?.onReview}
                />
              ),
            )}
          </>
        }
      />
    </ReplyActivityProvider>
  );
}

type CastingChecklist = {
  key: string;
  anchor?: string;
  status: RunStatus;
  progress?: CastingProgress;
  published: boolean;
  interrupt?: Interrupt;
  active: boolean;
};

function castingPlans(page: Ai["snapshot"]): CastingChecklist[] {
  if (!page) return [];
  const pending = (page.interrupts as readonly Interrupt[]).find(
    (item) => item.reason === "casting_audition_approval",
  );
  const castRuns = page.runs.filter((run) =>
    run.workspaceContext?.action === "cast" || (pending && page.run?.id === run.id),
  );
  if (!castRuns.length) return [];
  const { records } = page;
  const runs = new Map(page.runs.map((run) => [run.id, run]));
  const castingCalls = new Set(
    (page.messages as Message[])
      .filter((message) => message.role === "assistant" && message.toolCalls?.some(
        (call) => ["cast_voices", "propose_auditions"].includes(call.function.name),
      ))
      .map((message) => message.id),
  );
  function anchor(runId: string) {
    const replies = records.filter((row) => row.runId === runId && row.role === "assistant");
    return (replies.find((row) => castingCalls.has(row.id)) ?? replies[0])?.id;
  }

  const plans = new Map<string, CastingChecklist>();
  const keys = new Map<string, string>();
  for (const run of castRuns) {
    const active = page.run?.id === run.id;
    const interrupt = active ? pending : undefined;

    const parent = run.retryOf ? runs.get(run.retryOf) : undefined;
    const progress = page.castingProgress[run.id];
    // Approval starts a cast run, including when the original request was ordinary chat.
    // A manual execution retry also has retryOf, but does not insert a new user turn.
    const continuation = parent && run.workspaceContext?.action === "cast" &&
      (progress || (parent.status === "waiting_for_input" || parent.status === "interrupted") &&
        page.records.some((row) => row.runId === run.id && row.role === "user"));
    const key = continuation ? keys.get(parent.id) ?? parent.id : run.id;
    const previous = plans.get(key);
    keys.set(run.id, key);
    plans.set(key, {
      key,
      anchor: previous?.anchor ?? (continuation ? anchor(parent.id) : undefined) ?? anchor(run.id),
      status: run.status,
      progress: progress ?? previous?.progress,
      published: previous?.published || page.records.some((row) =>
        row.runId === run.id && row.results.some((item) => item.kind === "casting_suggestion"),
      ),
      interrupt,
      active,
    });
  }
  return [...plans.values()];
}

function answersBlocked(ai: Ai, retryDisabled?: boolean) {
  return (
    ai.pendingStart ||
    !!ai.recoveredStart ||
    ai.loading ||
    ai.readFailure ||
    !!retryDisabled
  );
}

function CastingPlanInWorkspace({
  plan,
}: {
  plan: ReturnType<typeof castingPlans>[number];
}) {
  const { ai, projectId, retryDisabled } = useWorkspace();
  return (
    <CastingPlan
      answerTarget={
        plan.interrupt ? `agent-answers-${ai.sessionId}-casting` : undefined
      }
      projectId={projectId}
      status={plan.status}
      progress={plan.progress}
      published={plan.published}
      interrupt={plan.interrupt}
      blocked={answersBlocked(ai, retryDisabled)}
      accept={ai.acceptAnswers}
    />
  );
}

/** Native scroll events cover wheel, trackpad, touch and keyboard navigation. */
function ThreadEarlierLoader() {
  const { ai } = useWorkspace();
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const firstId = useAuiState(s => s.thread.messages[0]?.id);
  const previousFirst = useRef<string | undefined>(undefined);
  const load = async () => {
    if (pending.current || ai.olderLoading || !ai.hasOlder) return;
    pending.current = true;
    previousFirst.current = firstId;
    try {
      await ai.loadOlder();
    } finally {
      pending.current = false;
    }
  };
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    const viewport = button.current?.closest<HTMLElement>('[data-slot="aui_thread-viewport"]');
    if (!viewport || !ai.hasOlder || ai.readFailure) return;
    let previous = viewport.scrollTop;
    const onScroll = () => {
      const top = viewport.scrollTop;
      if (!viewport.closest("[inert]") && top < previous && top <= viewport.clientHeight / 2) void latest.current();
      previous = top;
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", onScroll);
  }, [ai.hasOlder, ai.readFailure]);
  // The host cursor arrives before the replayed messages. Removing the last
  // page button in that gap clamps the viewport before it can anchor the prepend.
  if (!ai.hasOlder && !(ai.olderLoading && firstId === previousFirst.current)) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      ref={button}
      data-slot="agent-load-earlier"
      className="mb-6 self-center rounded-full text-muted-foreground"
      disabled={ai.olderLoading}
      onClick={() => void load()}
    >
      {ai.olderLoading ? t`正在加载更早的消息…` : t`加载更早的消息`}
    </Button>
  );
}

/** End-of-flow zone: pending answers, recovery, failures, retry. */
function ThreadTrailing() {
  const { t } = useLingui();
  const { ai, projectId, retryDisabled, castingPlans: plans } = useWorkspace();
  const [acting, setActing] = useState(false);
  const casting =
    plans.find((plan) => plan.interrupt) ?? plans.find((plan) => plan.active);
  const hasCastingAnchor = useAuiState(
    (state) =>
      !!casting?.anchor &&
      state.thread.messages.some((message) => message.id === casting.anchor),
  );
  const questions =
    (ai.snapshot?.interrupts as readonly Interrupt[] | undefined)?.filter(
      (item) => item.id !== casting?.interrupt?.id,
    ) ?? [];
  async function act(operation: () => Promise<void>) {
    setActing(true);
    try {
      await operation();
    } finally {
      setActing(false);
    }
  }
  const failed = ai.failure || ai.readFailure;
  return (
    <div className="flex min-w-0 flex-col gap-3 py-3 empty:hidden">
      {casting && !hasCastingAnchor && (
        <CastingPlanInWorkspace key={casting.key} plan={casting} />
      )}
      {questions.length > 0 ? (
        <AgentQuestionGroup
          key={ai.sessionId}
          projectId={projectId}
          sessionId={ai.sessionId}
          interrupts={questions}
          blocked={answersBlocked(ai, retryDisabled)}
          accept={ai.acceptAnswers}
        />
      ) : null}
      {ai.pendingStart ? (
        <StartRecovery
          busy={ai.checkingPending}
          missing={ai.pendingStatus === "missing"}
          onCheck={() => void ai.checkPendingStart()}
          onRetry={() => void ai.retryPendingStart()}
          onStop={() => void ai.stopPendingRecovery()}
        />
      ) : ai.recoveredStart ? (
        <StartRecovered
          outcome={ai.recoveredStart}
          onAcknowledge={ai.acknowledgeRecoveredStart}
        />
      ) : null}
      {failed ? (
        <ErrorState
          title={
            ai.readFailure
              ? t`会话读取未完成，已有内容可能过时。`
              : (ai.failure?.message ?? "")
          }
          retryLabel={ai.readFailure ? t`重新读取会话` : t`重试执行`}
          retrying={acting}
          disabled={
            !ai.readFailure && (retryDisabled || ai.pendingStart || ai.loading)
          }
          onRetry={() =>
            void act(ai.readFailure ? () => ai.refresh() : ai.chat.regenerate)
          }
        />
      ) : null}
    </div>
  );
}
