import {
  groupPartByType,
  MessagePrimitive,
  ReadonlyThreadProvider,
  ThreadPrimitive,
  type ThreadMessage,
  useAuiState,
} from "@assistant-ui/react";
import { SessionPlan } from "./session-plan";
import { TaskArtifacts } from "./task-artifacts";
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
import type { useAiSession } from "@/hooks/use-ai-session";
import { activeRun } from "@/lib/ai";
import type { SubagentStatus, ToolState } from "@/lib/bindings";
import { cn } from "@/lib/utils";
import {
  ArrowLeftIcon,
  ChevronRightIcon,
  MessageCircleQuestionIcon,
  SquareIcon,
  UsersIcon,
} from "@/components/icons";
import { TooltipIconButton } from "@/components/assistant-ui/elements/tooltip-icon-button";
import { Button } from "@/components/ui/button";
import { ActivityGroup } from "@/components/assistant-ui/elements/activity-group";
import {
  LiveActivityLabel,
  ReplyActivityProvider,
} from "@/components/assistant-ui/elements/live-activity";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import { useAgentToolPresentation } from "@/components/assistant-ui/tools/agent-tool-ui";
import {
  formatElapsed,
  taskTimingOf,
  useTaskElapsed,
} from "@/components/assistant-ui/utils/task";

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
    <span data-slot="activity-row-elapsed" className="shrink-0 tabular-nums">
      {formatElapsed(elapsed)}
    </span>
  );
}

export function SubagentDirectoryButton() {
  const { entries, open } = useNavigation();
  const { t } = useLingui();
  if (!entries.length) return null;
  const running = entries.filter(
    (entry) => entry.task.state === "running",
  ).length;
  return (
    <Button
      variant="ghost"
      size="sm"
      className="mb-1 h-7 max-w-full self-start px-2 text-xs text-muted-foreground"
      data-subagent-directory
      aria-label={t`子任务目录`}
      onClick={(event) => open("directory", event.currentTarget)}
    >
      <UsersIcon />
      {t`子任务`} <span className="tabular-nums">{entries.length}</span>
      {running > 0 && <span>· {t`${running} 个运行中`}</span>}
      <ChevronRightIcon />
    </Button>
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
      <div className="flex min-w-0 items-center">
        <Button
          variant="ghost"
          size="sm"
          className="h-auto min-w-0 flex-1 justify-start gap-1.5 p-1.5 text-xs font-normal text-muted-foreground"
          aria-label={t`查看子任务：${title}`}
          title={title}
          data-subagent-link={JSON.stringify([recordId, task.id])}
          onClick={(event) =>
            open({ recordId, taskId: task.id }, event.currentTarget)
          }
        >
          <UsersIcon />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-start",
              directory && "text-sm font-medium text-foreground",
            )}
          >
            {liveLabel ? (
              <LiveActivityLabel>{liveLabel}</LiveActivityLabel>
            ) : (
              title
            )}
            {parentTitle && (
              <small className="block truncate text-xs font-normal text-muted-foreground">
                {parentTitle}
              </small>
            )}
          </span>
          {!liveLabel && (
            <span
              className={cn(
                "shrink-0",
                task.state === "failed" && "text-warning-foreground",
              )}
            >
              <StatusLabel state={task.state} />
            </span>
          )}
          <Elapsed task={task} />
          <ChevronRightIcon className="size-3" />
        </Button>
        {actionable && (
          <>
            <TooltipIconButton
              size="icon-xs"
              tooltip={t`追问 ${title}`}
              aria-pressed={collaboration.target?.task.id === task.id}
              className="aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
              onClick={() => {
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
      <TaskArtifacts results={task.results} chapterId={ai.snapshot?.contexts[entry.runId ?? ""]?.chapterId} />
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

function Directory() {
  const { entries, ai } = useNavigation();
  const directory = useRef<HTMLDivElement>(null);
  const paging = useRef(false);
  const { t } = useLingui();
  return (
    <div ref={directory}>
      {[true, false].map((active) => {
        const rows = entries.filter(
          ({ task }) => (task.state === "running") === active,
        );
        if (!rows.length) return null;
        return (
          <section key={String(active)} className="pb-4">
            <h3 className="px-1.5 pb-1 text-xs font-medium">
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

const childGroups = groupPartByType({
  reasoning: ["group-activity"],
  "tool-call": ["group-activity"],
  "standalone-tool-call": ["group-activity"],
});

function ChildMessage({
  entry,
  lastAssistantId,
}: {
  entry: Entry;
  lastAssistantId?: string;
}) {
  const present = useAgentToolPresentation();
  const assistant = useAuiState((s) => s.message.id === lastAssistantId);
  return (
    <MessagePrimitive.Root className="min-w-0 space-y-1 text-sm wrap-break-word">
      <ReplyActivityProvider
        hostRunning={assistant && entry.task.state === "running"}
      >
        <MessagePrimitive.GroupedParts groupBy={childGroups} indicator="never">
          {({ part }) => {
            if (part.type === "group-activity")
              return (
                <ActivityGroup
                  indices={part.indices}
                  present={present}
                  taskRow={(call, label) => (
                    <TranscriptTaskLink
                      recordId={entry.recordId}
                      taskId={call.toolCallId}
                      fallback={present(call).title}
                      liveLabel={label}
                    />
                  )}
                />
              );
            if (part.type === "text") return <MarkdownText />;
            return false;
          }}
        </MessagePrimitive.GroupedParts>
      </ReplyActivityProvider>
    </MessagePrimitive.Root>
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
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const region = viewport.current;
    const body = content.current;
    if (!region || !body) return;
    let lastTop = region.scrollTop;
    const resize = () => {
      if (region.scrollTop < lastTop - 1) following.current = false;
      if (
        following.current &&
        !region.closest("[inert]") &&
        !region.contains(document.activeElement)
      )
        region.scrollTop = region.scrollHeight;
      lastTop = region.scrollTop;
    };
    const scroll = () => {
      following.current =
        region.scrollHeight - region.clientHeight - region.scrollTop <= 2;
      lastTop = region.scrollTop;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(region);
    observer.observe(body);
    region.addEventListener("scroll", scroll, { passive: true });
    resize();
    return () => {
      observer.disconnect();
      region.removeEventListener("scroll", scroll);
    };
  }, []);
  const lastAssistantId = messages
    ?.filter((m) => m.role === "assistant")
    .at(-1)?.id;
  const hasContent = messages?.some((m) =>
    m.content.some((p) => p.type !== "text" || p.text.trim()),
  );
  return (
    <div
      ref={viewport}
      role="log"
      aria-label={t`子任务会话`}
      className="min-h-0 flex-1 overflow-y-auto"
    >
      <div ref={content} className="space-y-3 p-3">
        <SessionPlan items={entry.task.plan} />
        {hasContent && messages ? (
          <ReadonlyThreadProvider messages={messages}>
            <ThreadPrimitive.Messages>
              {() => (
                <ChildMessage entry={entry} lastAssistantId={lastAssistantId} />
              )}
            </ThreadPrimitive.Messages>
          </ReadonlyThreadProvider>
        ) : (
          <p className="text-sm text-muted-foreground">
            {entry.task.state === "running"
              ? t`等待子任务输出…`
              : t`没有子任务输出`}
          </p>
        )}
        <TaskArtifacts results={entry.task.results} chapterId={ai.snapshot?.contexts[entry.runId ?? ""]?.chapterId} />
      </div>
    </div>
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
          aria-hidden={visits.length > 0 || undefined}
          className={cn(
            "flex min-h-0 flex-1 flex-col",
            visits.length > 0 && "opacity-0",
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
              aria-hidden={!current || undefined}
              data-current-subagent-pane={current || undefined}
              className={cn(
                "absolute inset-0 flex min-h-0 flex-col bg-card",
                !current && "opacity-0",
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
