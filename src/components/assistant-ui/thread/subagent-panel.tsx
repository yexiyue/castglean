import {
  ReadonlyThreadProvider,
  type ThreadMessage,
  useAuiState,
} from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  createContext,
  type ReactNode,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityGroup,
  ReplyActivityStatus,
  type ToolCallPart,
} from "@/components/assistant-ui/elements/activity-group";
import {
  LiveActivityLabel,
  ReplyActivityProvider,
} from "@/components/assistant-ui/elements/live-activity";
import { ShimmerLabel } from "@/components/assistant-ui/elements/surfaces";
import {
  Thread,
  ThreadAssistantMessage,
  type ThreadGroupPart,
} from "@/components/assistant-ui/elements/thread.aui";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import {
  AgentToolUI,
  useAgentToolPresentation,
} from "@/components/assistant-ui/tools/agent-tool-ui";
import {
  DomainToolResult,
  domainToolNames,
} from "@/components/assistant-ui/tools/domain-tool-card";
import {
  formatElapsed,
  taskTimingOf,
  useTaskElapsed,
} from "@/components/assistant-ui/utils/task";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  MessageCircleQuestionIcon,
  SquareIcon,
  UsersIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import type { useAiSession } from "@/hooks/use-ai-session";
import { activeRun } from "@/lib/ai";
import type { SubagentStatus, ToolState } from "@/lib/bindings";
import { cn } from "@/lib/utils";
import { SessionPlan } from "./session-plan";
import {
  ComposerStatusRow,
  StatusCapsule,
  useCloseStatusCapsule,
} from "./status-capsule";
import { TaskArtifacts } from "./task-artifacts";

type Ai = ReturnType<typeof useAiSession>;
type Task = Omit<SubagentStatus, "state"> & { state: ToolState | "ended" };
type Entry = { recordId: string; runId?: string | null; task: Task };
type Location = { recordId: string; taskId: string };
type Destination = Location | "directory";
type Visit = { destination: Destination; trigger: HTMLElement };
type Navigation = {
  entries: Entry[];
  ai: Ai;
  showComposer: () => void;
  open: (destination: Destination, trigger: HTMLElement) => void;
};
const NavigationContext = createContext<Navigation | null>(null);

function useNavigation() {
  const value = useContext(NavigationContext);
  if (!value) throw new Error("Missing subagent navigation");
  return value;
}

function StatusLabel({ state }: { state: Task["state"] }) {
  const { t } = useLingui();
  return {
    running: t`运行中`,
    completed: t`已完成`,
    interrupted: t`已停止`,
    ended: t`已结束`,
    failed: t`失败`,
  }[state];
}

function Elapsed({ task }: { task: Task }) {
  const elapsed = useTaskElapsed(
    taskTimingOf({ result: { timing: task.timing } }),
    task.state === "running",
  );
  return elapsed === undefined ? null : (
    <span
      data-slot="activity-row-elapsed"
      className="shrink-0 self-center tabular-nums"
    >
      {formatElapsed(elapsed)}
    </span>
  );
}

export function SubagentDirectoryButton() {
  const { entries } = useNavigation();
  const { t } = useLingui();
  if (!entries.length) return null;
  const running = entries.filter(
    (entry) => entry.task.state === "running",
  ).length;
  const failed = entries.filter(
    (entry) => entry.task.state === "failed",
  ).length;
  const finished = entries.length - running;
  const primaryCount = running > 0 ? running : finished;
  return (
    <StatusCapsule
      id="activity"
      icon={<UsersIcon />}
      label={running > 0 ? <ShimmerLabel>{t`活跃中`}</ShimmerLabel> : t`已结束`}
      secondary={
        <>
          <span>{primaryCount}</span>
          {failed > 0 ? (
            <>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <CircleAlertIcon
                aria-hidden
                className="size-3! text-destructive"
              />
              <span>{failed}</span>
            </>
          ) : null}
        </>
      }
      ariaLabel={t`子任务目录`}
      title={t`子任务目录`}
      popoverTitle={t`子任务目录`}
      dataSubagentDirectory
    >
      <Directory compact />
    </StatusCapsule>
  );
}

function TaskLink({
  entry,
  liveLabel,
  controls,
  directory,
  parentTitle,
}: {
  entry: Entry;
  liveLabel?: string;
  controls?: boolean;
  directory?: boolean;
  parentTitle?: string;
}) {
  const { open, ai, showComposer } = useNavigation();
  const closeCapsule = useCloseStatusCapsule();
  const { t } = useLingui();
  const { task, recordId } = entry;
  const title = task.title;
  const collaboration = ai.collaboration;
  const actionable =
    controls &&
    entry.runId === ai.snapshot?.run?.id &&
    task.state === "running" &&
    collaboration.runningTask(task.id);
  const stopState = actionable && collaboration.stopState(task.id);
  return (
    <div
      data-slot="subagent-row"
      data-tool-call-id={task.id}
      className="min-w-0"
    >
      <div
        className={cn(
          "flex min-w-0 items-center gap-1",
          directory && "rounded-lg px-1 py-0.5 hover:bg-muted/60",
        )}
      >
        <Button
          variant="ghost"
          size="sm"
          className={cn(
            "h-auto min-w-0 flex-1 justify-start gap-2 text-xs font-normal text-muted-foreground",
            directory ? "items-start p-1.5 hover:bg-transparent" : "p-1.5",
          )}
          aria-label={t`查看子任务：${title}`}
          title={title}
          data-subagent-link={JSON.stringify([recordId, task.id])}
          onClick={(event) => {
            const trigger = closeCapsule
              ? (document.querySelector<HTMLElement>(
                  "[data-subagent-directory]",
                ) ?? event.currentTarget)
              : event.currentTarget;
            closeCapsule?.();
            open({ recordId, taskId: task.id }, trigger);
          }}
        >
          <UsersIcon className={directory ? "mt-0.5 shrink-0" : undefined} />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-start",
              directory &&
                "line-clamp-2 text-sm leading-5 font-medium whitespace-normal text-foreground",
            )}
          >
            {liveLabel ? (
              <LiveActivityLabel>{liveLabel}</LiveActivityLabel>
            ) : (
              title
            )}
            {parentTitle && (
              <small className="mt-0.5 block truncate text-xs font-normal text-muted-foreground">
                {parentTitle}
              </small>
            )}
          </span>
          {!liveLabel && (
            <span
              className={cn(
                "shrink-0 self-center",
                task.state === "failed" && "text-destructive",
              )}
            >
              <StatusLabel state={task.state} />
            </span>
          )}
          <Elapsed task={task} />
          <ChevronRightIcon className="size-3 shrink-0 self-center" />
        </Button>
        {actionable && (
          <>
            <TooltipIconButton
              size="icon-xs"
              tooltip={t`追问 ${title}`}
              aria-pressed={collaboration.target?.task.id === task.id}
              className="aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
              onClick={() => {
                closeCapsule?.();
                showComposer();
                collaboration.focusTask(task.id);
              }}
            >
              <MessageCircleQuestionIcon />
            </TooltipIconButton>
            <TooltipIconButton
              size="icon-xs"
              tooltip={
                stopState === "pending"
                  ? t`正在停止 ${title}`
                  : t`停止 ${title}`
              }
              aria-busy={stopState === "pending"}
              disabled={stopState === "pending"}
              onClick={() => void collaboration.stopTask(task.id)}
            >
              <SquareIcon />
            </TooltipIconButton>
          </>
        )}
      </div>
      <TaskArtifacts
        results={task.results}
        chapterId={ai.snapshot?.contexts[entry.runId ?? ""]?.chapterId}
      />
      {stopState === "failed" && (
        <p
          role="alert"
          className="px-1.5 text-xs text-destructive"
        >{t`未能停止子任务，可再次点击停止。`}</p>
      )}
    </div>
  );
}

export function TranscriptTaskLink({
  recordId,
  taskId,
  fallback,
  liveLabel,
  controls,
}: Location & {
  fallback: string;
  liveLabel?: string;
  controls?: boolean;
}) {
  const { entries } = useNavigation();
  const entry = entries.find(
    (item) => item.recordId === recordId && item.task.id === taskId,
  );
  return entry ? (
    <TaskLink entry={entry} liveLabel={liveLabel} controls={controls} />
  ) : (
    <span className="text-xs text-muted-foreground">{fallback}</span>
  );
}

function Directory({ compact = false }: { compact?: boolean }) {
  const { entries, ai } = useNavigation();
  const directory = useRef<HTMLDivElement>(null);
  const paging = useRef(false);
  const { t } = useLingui();
  return (
    <div ref={directory} className="space-y-2">
      {[true, false].map((active) => {
        const rows = entries.filter(
          ({ task }) => (task.state === "running") === active,
        );
        if (!rows.length) return null;
        return (
          <section
            key={String(active)}
            className={compact ? "space-y-0.5" : "pb-4"}
          >
            <h3 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
              {active ? t`运行中` : t`已结束`}
            </h3>
            {rows.map((entry) => (
              <TaskLink
                key={JSON.stringify([entry.recordId, entry.task.id])}
                entry={entry}
                controls
                directory
                parentTitle={
                  entry.task.parent
                    ? entries.find(
                        (item) =>
                          item.recordId === entry.recordId &&
                          item.task.id === entry.task.parent,
                      )?.task.title
                    : undefined
                }
              />
            ))}
          </section>
        );
      })}
      {ai.readFailure && (
        <p
          role="alert"
          className="p-1.5 text-xs text-destructive"
        >{t`会话读取未完成，已有内容可能过时。`}</p>
      )}
      {ai.hasOlder && (
        <Button
          size="sm"
          variant="ghost"
          disabled={ai.olderLoading}
          onClick={async () => {
            if (paging.current) return;
            paging.current = true;
            const region = directory.current;
            const before = new Set(
              region?.querySelectorAll("[data-subagent-link]"),
            );
            try {
              const loaded = await ai.loadOlder();
              if (loaded)
                requestAnimationFrame(() => {
                  if (!region?.isConnected || region.closest("[inert]")) return;
                  const next = Array.from(
                    region.querySelectorAll<HTMLElement>(
                      "[data-subagent-link]",
                    ),
                  ).find((link) => !before.has(link));
                  next?.focus();
                });
            } finally {
              paging.current = false;
            }
          }}
        >
          {ai.olderLoading ? t`正在加载更早的消息…` : t`加载更早的消息`}
        </Button>
      )}
    </div>
  );
}

type SubagentTranscriptValue = {
  entry: Entry;
  lastAssistantId?: string;
  chapterId?: string | null;
};

const SubagentTranscriptContext = createContext<SubagentTranscriptValue | null>(
  null,
);

function useSubagentTranscript() {
  const value = useContext(SubagentTranscriptContext);
  if (!value) throw new Error("Missing subagent transcript context");
  return value;
}

function subagentActivityResult(part: ToolCallPart) {
  return domainToolNames.includes(part.toolName) ? (
    <DomainToolResult result={part.result} isError={part.isError} />
  ) : null;
}

function SubagentActivityGroup({
  group,
  hideSteps,
}: {
  group: ThreadGroupPart;
  hideSteps?: boolean;
}) {
  const { entry } = useSubagentTranscript();
  const present = useAgentToolPresentation();
  return (
    <ActivityGroup
      indices={group.indices}
      hideSteps={hideSteps}
      present={present}
      taskRow={(call, label) => (
        <TranscriptTaskLink
          recordId={entry.recordId}
          taskId={call.toolCallId}
          fallback={present(call).title}
          liveLabel={label}
        />
      )}
      result={subagentActivityResult}
    />
  );
}

function SubagentAssistantMessage() {
  const { entry, lastAssistantId } = useSubagentTranscript();
  const assistant = useAuiState((s) => s.message.id === lastAssistantId);
  const hostRunning = assistant && entry.task.state === "running";
  const startedAtMs = taskTimingOf({
    result: { timing: entry.task.timing },
  })?.startedAt;
  return (
    <ReplyActivityProvider hostRunning={hostRunning}>
      <ThreadAssistantMessage
        readOnly
        showRuntimeError={false}
        showIndicator={false}
        activityFooter={
          hostRunning ? (
            <ReplyActivityStatus
              startedAtSeconds={
                startedAtMs != null ? startedAtMs / 1000 : undefined
              }
            />
          ) : null
        }
      />
    </ReplyActivityProvider>
  );
}

function SubagentEmptyState() {
  const { entry } = useSubagentTranscript();
  const { t } = useLingui();
  return (
    <p className="py-2 text-sm text-muted-foreground">
      {entry.task.state === "running" ? t`等待子任务输出…` : t`没有子任务输出`}
    </p>
  );
}

function SubagentTrailingArtifacts() {
  const { entry, chapterId } = useSubagentTranscript();
  if (!entry.task.results?.length) return null;
  return (
    <div className="py-3">
      <TaskArtifacts results={entry.task.results} chapterId={chapterId} />
    </div>
  );
}

// Search only the owning assistant reply. Older runs can reuse a call ID.
function childMessages(
  messages: readonly ThreadMessage[],
  id: string,
): readonly ThreadMessage[] | undefined {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.content) {
      if (part.type !== "tool-call" || !part.messages) continue;
      if (part.toolCallId === id) return part.messages;
      const nested = childMessages(part.messages, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

function Transcript({ entry }: { entry: Entry }) {
  const { ai } = useNavigation();
  const messages = useAuiState((s) => {
    const record = s.thread.messages.find((m) => m.id === entry.recordId);
    return record && childMessages([record], entry.task.id);
  });
  const { t } = useLingui();
  const visibleMessages = useMemo(
    () =>
      messages?.filter((m) =>
        m.content.some((p) => p.type !== "text" || Boolean(p.text.trim())),
      ) ?? [],
    [messages],
  );
  const lastAssistantId = visibleMessages
    ?.filter((m) => m.role === "assistant")
    .at(-1)?.id;
  const chapterId = ai.snapshot?.contexts[entry.runId ?? ""]?.chapterId;
  const transcriptValue = useMemo(
    () => ({ entry, lastAssistantId, chapterId }),
    [entry, lastAssistantId, chapterId],
  );
  const running = entry.task.state === "running";
  return (
    <SubagentTranscriptContext.Provider value={transcriptValue}>
      <ReadonlyThreadProvider messages={visibleMessages}>
        <Thread
          autoFocus={false}
          promptSubmission={0}
          replaying={ai.loading || ai.olderLoading}
          running={running}
          viewportLabel={t`子任务会话`}
          composer={
            entry.task.plan?.length ? (
              <div className="pb-2">
                <ComposerStatusRow>
                  <SessionPlan items={entry.task.plan} />
                </ComposerStatusRow>
              </div>
            ) : undefined
          }
          components={{
            ToolFallback: AgentToolUI,
            ActivityGroup: SubagentActivityGroup,
            AssistantMessage: SubagentAssistantMessage,
            Welcome: SubagentEmptyState,
            Trailing: SubagentTrailingArtifacts,
            Composer: null,
          }}
        />
      </ReadonlyThreadProvider>
    </SubagentTranscriptContext.Provider>
  );
}

export function SubagentPanel({
  ai,
  children,
}: {
  ai: Ai;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const entries = useMemo<Entry[]>(() => {
    const page = ai.snapshot;
    if (!page || page.session.id !== ai.sessionId) return [];
    const liveRunId = activeRun(page.run) ? page.run?.id : undefined;
    return [...page.records].reverse().flatMap((record) =>
      (record.subagents ?? []).map((task) => ({
        recordId: record.id,
        runId: record.runId,
        // The last child snapshot may predate a crash or an inherited fork.
        task:
          task.state === "running" && (!liveRunId || record.runId !== liveRunId)
            ? { ...task, state: "ended" as const }
            : task,
      })),
    );
  }, [ai.snapshot, ai.sessionId]);
  const [visits, setVisits] = useState<Visit[]>([]);
  useLayoutEffect(() => {
    if (ai.answerVisit?.session === ai.sessionId) setVisits([]);
  }, [ai.answerVisit, ai.sessionId]);
  const returnFocus = useRef<HTMLElement | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const open = (destination: Destination, trigger: HTMLElement) =>
    setVisits((previous) => [...previous, { destination, trigger }]);
  const back = () => {
    returnFocus.current = visits.at(-1)?.trigger ?? null;
    setVisits((previous) => previous.slice(0, -1));
  };
  useLayoutEffect(() => {
    const previous = returnFocus.current;
    returnFocus.current = null;
    if (!visits.length && !previous) return;
    const scope =
      container.current?.querySelector("[data-current-subagent-pane]") ??
      container.current;
    const link = previous?.dataset.subagentLink;
    const replacement = link
      ? scope?.querySelector<HTMLElement>(
          `[data-subagent-link="${CSS.escape(link)}"]`,
        )
      : undefined;
    const target =
      previous?.isConnected &&
      previous.getClientRects().length &&
      !previous.closest("[inert]")
        ? previous
        : ((replacement?.getClientRects().length ? replacement : undefined) ??
          container.current?.querySelector<HTMLElement>(
            "[data-current-subagent-pane] [data-subagent-back]",
          ) ??
          (previous &&
            container.current?.querySelector<HTMLElement>(
              "[data-subagent-directory]",
            )));
    target?.focus({ preventScroll: true });
  }, [visits.length]);
  return (
    <NavigationContext.Provider
      value={{ entries, open, ai, showComposer: () => setVisits([]) }}
    >
      <div
        ref={container}
        className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div
          inert={visits.length > 0}
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            visits.length > 0 && "invisible",
          )}
        >
          {children}
        </div>
        {visits.map(({ destination }, index) => {
          const current = index === visits.length - 1;
          const entry =
            destination !== "directory"
              ? entries.find(
                  (item) =>
                    item.recordId === destination.recordId &&
                    item.task.id === destination.taskId,
                )
              : undefined;
          const title = entry?.task.title ?? t`子任务目录`;
          return (
            <section
              key={JSON.stringify(destination)}
              inert={!current}
              data-current-subagent-pane={current || undefined}
              className={cn(
                "absolute inset-0 flex min-h-0 flex-col bg-card",
                !current && "invisible",
              )}
              aria-label={title}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !event.defaultPrevented) {
                  event.stopPropagation();
                  back();
                }
              }}
            >
              <header className="flex min-w-0 items-center gap-1.5 border-b px-2 py-1.5">
                <Button
                  data-subagent-back
                  variant="ghost"
                  size="icon-sm"
                  onClick={back}
                  aria-label={t`返回上一级`}
                  title={t`返回上一级`}
                >
                  <ArrowLeftIcon />
                </Button>
                <h2
                  className="min-w-0 flex-1 truncate text-sm font-medium"
                  title={title}
                >
                  {title}
                </h2>
                {entry && (
                  <span className="flex shrink-0 gap-1.5 text-xs text-muted-foreground">
                    <StatusLabel state={entry.task.state} />
                    <Elapsed task={entry.task} />
                  </span>
                )}
              </header>
              {destination === "directory" ? (
                <div className="min-h-0 overflow-y-auto p-2">
                  <Directory />
                </div>
              ) : entry ? (
                <Transcript entry={entry} />
              ) : (
                <p className="p-3 text-sm text-muted-foreground">
                  <Trans>子任务当前不可用</Trans>
                </p>
              )}
            </section>
          );
        })}
      </div>
    </NavigationContext.Provider>
  );
}
