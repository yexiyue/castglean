import type { Interrupt } from "@ag-ui/core";
import {
  ActionBarMorePrimitive,
  AssistantRuntimeProvider,
  AuiConfig,
  defineToolkit,
  type ToolCallMessagePartProps,
  Tools,
  useAuiState,
} from "@assistant-ui/react";
import { useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityGroup,
  ReplyActivityStatus,
  type ToolCallPart,
} from "@/components/assistant-ui/elements/activity-group";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
import { ReplyActivityProvider } from "@/components/assistant-ui/elements/live-activity";
import {
  Thread,
  ThreadAssistantMessage,
  type ThreadGroupPart,
} from "@/components/assistant-ui/elements/thread.aui";
import { SessionAnswer } from "@/components/assistant-ui/input/session-input";
import { AgentQuestionGroup } from "@/components/assistant-ui/tools/agent-question-group";
import { AgentResult } from "@/components/assistant-ui/tools/agent-result";
import {
  AgentToolUI,
  ChapterAnalysisTool,
  ListenToChapterTool,
  SelectionAttributionTool,
  SplitProposalTool,
  useAgentToolPresentation,
} from "@/components/assistant-ui/tools/agent-tool-ui";
import { CastingApproval } from "@/components/assistant-ui/tools/casting-approval";
import { CastingPlan } from "@/components/assistant-ui/tools/casting-plan";
import { ChapterListProgress } from "@/components/assistant-ui/tools/chapter-analysis-task";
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
import {
  StartRecovered,
  StartRecovery,
} from "@/components/assistant-ui/tools/start-recovery";
import {
  castingStepIds,
  completedTurnSummaryStart,
  unresolvedTurnFailures,
} from "@/components/assistant-ui/utils/activity";
import { taskLabel } from "@/components/assistant-ui/utils/task";
import { ChatBranchIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { useAiSession } from "@/hooks/use-ai-session";
import { activeRun } from "@/lib/ai";
import { SessionPlan } from "./session-plan";
import { ComposerStatusRow } from "./status-capsule";
import {
  SubagentDirectoryButton,
  SubagentPanel,
  TranscriptTaskLink,
} from "./subagent-panel";
import { TaskArtifacts } from "./task-artifacts";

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
      analyze_chapters: {
        type: "backend",
        render: AnalysisCall,
        display: "standalone",
      },
      analyze_chapter: {
        type: "backend",
        render: AnalysisCall,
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

function AnalysisCall(part: ToolCallMessagePartProps) {
  const { ai, chapterTitle } = useWorkspace();
  const messageId = useAuiState((state) => state.message.id);
  const page = ai.snapshot;
  const runId = page?.records.find((record) => record.id === messageId)?.runId;
  return (
    <>
      <ChapterAnalysisTool part={part} />
      {part.toolName === "analyze_chapters" && (
        <ChapterListProgress
          part={part}
          runId={ai.active && page?.run?.id === runId ? runId : undefined}
          chapterTitle={chapterTitle}
        />
      )}
    </>
  );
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
  const approval = plans.find((plan) => plan.interrupt)?.interrupt;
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
              running={ai.active}
              promptSubmission={ai.promptSubmission}
              composer={
                composer && (
                  <>
                    <ComposerStatusRow key={ai.sessionId}>
                      <SessionPlan items={ai.snapshot?.plan} />
                      <SubagentDirectoryButton />
                    </ComposerStatusRow>
                    <SessionAnswer.Provider
                      value={
                        approval ? (
                          <CastingApproval
                            key={approval.id}
                            id={`agent-answers-${ai.sessionId}-casting`}
                            interrupt={approval}
                            recovery={startNotice(ai)}
                            projectId={projectId}
                            blocked={answersBlocked(ai, retryDisabled)}
                            accept={ai.acceptAnswers}
                          />
                        ) : null
                      }
                    >
                      {composer}
                    </SessionAnswer.Provider>
                  </>
                )
              }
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
  const recordId = useAuiState((s) => s.message.id);
  return (
    <ActivityGroup
      indices={group.indices}
      hideSteps={hideSteps}
      present={present}
      taskRow={(part, liveLabel) => (
        <TranscriptTaskLink
          recordId={recordId}
          taskId={part.toolCallId}
          fallback={taskLabel(part.toolName, part.args)}
          liveLabel={liveLabel}
          controls
        />
      )}
      result={activityResult}
    />
  );
}

function AssistantMessageWithResults() {
  const { ai, projectId, castingPlans: plans } = useWorkspace();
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
  const toolResults = new Set(
    Object.values(record?.tools ?? {}).map((item) => item.id),
  );
  const results =
    record?.results.filter(
      (item) =>
        item.kind !== "chapter_split_proposal" || !toolResults.has(item.id),
    ) ?? [];
  const succeeded =
    runReply && run.status === "succeeded" && record?.status === "complete";
  const plan = plans.find((item) => item.anchor === id);
  const preparing = !record && plans.some((item) => item.active);
  const parts = useAuiState((state) =>
    plan || preparing ? state.message.parts : undefined,
  );
  const hiddenTools = parts && castingStepIds(parts);
  const hasContent = parts?.some((part) => {
    if (part.type === "text") return !!part.text.trim();
    if (part.type === "tool-call") return !hiddenTools?.has(part.toolCallId);
    return true;
  });
  const hasResult = Boolean(
    record?.results.length || toolResults.size || (plan && !plan.continued),
  );
  const summaryStart = useAuiState((s) =>
    succeeded
      ? completedTurnSummaryStart(
          s.message.parts,
          (name) => Boolean(s.tools.toolUIs?.[name]?.[0]?.standalone),
          hasResult ||
            s.message.parts.some(
              (part) =>
                part.type === "tool-call" &&
                part.toolName === "suggest_selection_attribution" &&
                part.result != null,
            ),
          hiddenTools,
        )
      : undefined,
  );
  const publishedAnalysis =
    run?.workspaceContext?.action === "analyze" &&
    !!run.workspaceContext.chapterId &&
    !!record?.results.some((result) => result.kind === "chapter_analysis");
  const failed = useAuiState((s) =>
    summaryStart === undefined
      ? 0
      : unresolvedTurnFailures(s.message.parts, publishedAnalysis),
  );
  const onlyPlan =
    plan &&
    !hasContent &&
    !results.length &&
    !record?.subagents?.length &&
    !record?.forkable &&
    !pastFailure;
  // AG-UI creates an empty streaming reply before its host record arrives.
  // The trailing plan already covers that handoff.
  if ((onlyPlan && plan.continued) || (preparing && !hasContent)) return null;
  return (
    <ReplyActivityProvider hostRunning={hostRunning}>
      <ThreadAssistantMessage
        hiddenToolCallIds={hiddenTools}
        readOnly={onlyPlan}
        showRuntimeError={false}
        turn={{ summaryStart, elapsedSeconds: run?.elapsedSeconds, failed }}
        activityFooter={
          summaryStart === undefined && !plan ? (
            <ReplyActivityStatus startedAtSeconds={run?.startedAtSeconds} />
          ) : null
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
            {plan && !plan.continued && (
              <CastingPlan
                key={plan.runId}
                status={plan.status}
                progress={plan.progress}
                published={plan.published}
                awaiting={!!plan.interrupt}
              />
            )}
            {succeeded &&
              record?.subagents?.map((task) => {
                const childResults = task.results?.filter(
                  (ref) =>
                    !results.some(
                      (other) => other.id === ref.id && other.kind === ref.kind,
                    ),
                );
                return childResults?.length ? (
                  <div key={task.id} className="space-y-1.5">
                    <p className="text-xs text-muted-foreground">
                      {task.title}
                    </p>
                    <TaskArtifacts results={childResults} />
                  </div>
                ) : null;
              })}
            {results.map((item) => (
              <AgentResult
                key={item.id}
                projectId={projectId}
                reference={item}
                version={domain?.version}
                onReview={domain?.onReview}
              />
            ))}
          </>
        }
      />
    </ReplyActivityProvider>
  );
}

function castingPlans(page: Ai["snapshot"]) {
  if (!page) return [];
  const pending = (page.interrupts as readonly Interrupt[]).find(
    (item) =>
      item.reason === "casting_audition_approval" &&
      item.metadata?.castingRunId === page.run?.id,
  );
  // Consuming an approval starts a new run. The original waiting row stays
  // in host history even after multiple rounds of feedback and retry.
  const continued = new Set(
    page.runs
      .filter((run) => run.workspaceContext?.action === "cast")
      .map((run) => run.retryOf),
  );
  const replaced = (run: NonNullable<Ai["snapshot"]>["runs"][number]) =>
    run.status === "waiting_for_input" && continued.has(run.id);
  return page.runs
    .filter(
      (run) =>
        run.workspaceContext?.action === "cast" ||
        replaced(run) ||
        page.castingProgress[run.id] ||
        pending?.metadata?.castingRunId === run.id,
    )
    .map((run) => {
      const records = page.records.filter((record) => record.runId === run.id);
      const message = page.messages.find((value) => {
        const msg = value as { role?: string; id?: string };
        return (
          msg.role === "assistant" &&
          records.some((record) => record.id === msg.id)
        );
      }) as { id: string } | undefined;
      return {
        runId: run.id,
        continued: replaced(run),
        anchor: message?.id,
        status: run.status,
        progress: page.castingProgress[run.id],
        published: records.some((record) =>
          record.results.some((item) => item.kind === "casting_suggestion"),
        ),
        interrupt:
          pending?.metadata?.castingRunId === run.id ? pending : undefined,
        active: page.run?.id === run.id,
      };
    });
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

/** Native scroll events cover wheel, trackpad, touch and keyboard navigation. */
function ThreadEarlierLoader() {
  const { ai } = useWorkspace();
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const firstId = useAuiState((s) => s.thread.messages[0]?.id);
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
    const viewport = button.current?.closest<HTMLElement>(
      '[data-slot="aui_thread-viewport"]',
    );
    if (!viewport || !ai.hasOlder || ai.readFailure) return;
    let previous = viewport.scrollTop;
    const onScroll = () => {
      const top = viewport.scrollTop;
      if (
        !viewport.closest("[inert]") &&
        top < previous &&
        top <= viewport.clientHeight / 2
      )
        void latest.current();
      previous = top;
    };
    viewport.addEventListener("scroll", onScroll, { passive: true });
    return () => viewport.removeEventListener("scroll", onScroll);
  }, [ai.hasOlder, ai.readFailure]);
  // The host cursor arrives before the replayed messages. Removing the last
  // page button in that gap clamps the viewport before it can anchor the prepend.
  if (!ai.hasOlder && !(ai.olderLoading && firstId === previousFirst.current))
    return null;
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

function startNotice(ai: Ai) {
  return ai.needsStartRecovery ? (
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
  ) : null;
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
  const failed = ai.readFailure || (ai.failure && !ai.needsStartRecovery);
  return (
    <div className="flex min-w-0 flex-col gap-3 py-3 empty:hidden">
      {casting && !hasCastingAnchor && (
        <CastingPlan
          key={casting.runId}
          status={casting.status}
          progress={casting.progress}
          published={casting.published}
          awaiting={!!casting.interrupt}
        />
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
      {!casting?.interrupt && startNotice(ai)}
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
