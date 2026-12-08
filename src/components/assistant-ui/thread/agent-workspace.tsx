import type { Interrupt } from "@ag-ui/core";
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
  useMemo,
  useState,
} from "react";
import {
  ActivityGroup,
  type ToolCallPart,
} from "@/components/assistant-ui/elements/activity-group";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { TaskTranscript } from "@/components/assistant-ui/elements/task-card.aui";
import { ErrorState } from "@/components/assistant-ui/elements/error-state";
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
  SelectionAttributionTool,
  SplitProposalTool,
  useAgentToolPresentation,
} from "@/components/assistant-ui/tools/agent-tool-ui";
import { CastingPlan } from "@/components/assistant-ui/tools/casting-plan";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import {
  DomainToolContext,
  type DomainToolContextValue,
  DomainToolProvider,
  type WorkspaceDomainContext,
} from "@/components/assistant-ui/tools/domain-tool-context";
import {
  DomainToolResult,
  domainToolNames,
} from "@/components/assistant-ui/tools/domain-tool-card";
import { ChapterAudioResult } from "@/components/assistant-ui/tools/result-surfaces/chapter-audio-result";
import {
  StartRecovered,
  StartRecovery,
} from "@/components/assistant-ui/tools/start-recovery";
import {
  ChatBranchIcon,
  MessageCircleQuestionIcon,
  SquareIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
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
        render: () => null,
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
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <Thread
              autoFocus={false}
              composer={composer}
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
          </div>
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

function SubagentActions({ id }: { id: string }) {
  const { ai } = useWorkspace();
  const { t } = useLingui();
  const [stopping, setStopping] = useState(false);
  const collaboration = ai.collaboration;
  const task = collaboration.runningTask(id);
  if (!task) return null;
  const title = task.title;
  return (
    <>
      <TooltipIconButton
        size="icon-xs"
        tooltip={t`追问 ${title}`}
        aria-pressed={collaboration.target?.task.id === id}
        onClick={() => collaboration.focusTask(id)}
      >
        <MessageCircleQuestionIcon />
      </TooltipIconButton>
      <TooltipIconButton
        size="icon-xs"
        tooltip={stopping ? t`正在停止 ${title}` : t`停止 ${title}`}
        disabled={stopping}
        onClick={async () => {
          setStopping(true);
          try {
            await collaboration.stopTask(id);
          } catch {
            // The session renders the host's rejection.
            setStopping(false);
          }
        }}
      >
        <SquareIcon />
      </TooltipIconButton>
    </>
  );
}

function WorkspaceActivityGroup({ group }: { group: ThreadGroupPart }) {
  const present = useAgentToolPresentation();
  return (
    <ActivityGroup
      group={group}
      present={present}
      nested={(messages) => (
        <TaskTranscript messages={messages} tools={AgentToolUI} />
      )}
      result={activityResult}
      trailing={(part) => <SubagentActions id={part.toolCallId} />}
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
    (context?.action === "listen" || context?.action === "analyze") &&
    !results.some((item) =>
      ["chapter_analysis", "chapter_audio"].includes(item.kind),
    );
  return (
    <ThreadAssistantMessage
      showRuntimeError={false}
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
          {progress && (
            <ChapterAnalysisTask
              runId={run.id}
              sequence={page?.session.sequence}
              runStatus={run.status}
              chapterTitle={
                context?.chapterId
                  ? chapterTitle?.(context.chapterId)
                  : undefined
              }
            />
          )}
          {plans
            .filter((plan) => plan.anchor === id)
            .map((plan) => (
              <CastingPlanInWorkspace key={plan.key} plan={plan} />
            ))}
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
  );
}

function castingPlans(page: Ai["snapshot"]) {
  if (!page) return [];
  const pending = (page.interrupts as readonly Interrupt[]).find(
    (item) => item.reason === "casting_audition_approval",
  );
  return page.runs
    .filter((run) => run.workspaceContext?.action === "cast")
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
        key: run.id,
        anchor: message?.id,
        status: run.status,
        progress: page.castingProgress[run.id],
        published: records.some((record) =>
          record.results.some((item) => item.kind === "casting_suggestion"),
        ),
        interrupt: page.run?.id === run.id ? pending : undefined,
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

/** Loads the page of messages before the restored window (host-side paging). */ function ThreadEarlierLoader() {
  const { ai } = useWorkspace();
  const { t } = useLingui();
  if (!ai.hasOlder) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      data-slot="agent-load-earlier"
      className="mb-6 self-center rounded-full text-muted-foreground"
      disabled={ai.olderLoading}
      onClick={() => void ai.loadOlder()}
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
