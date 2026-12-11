"use client";

import {
  type PartState,
  MessagePrimitive,
  useAuiState,
} from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import {
  type ElementType,
  type FC,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  activitiesOf,
  activityKind,
  isGroupableActivity,
  activityState,
  type Activity,
  type ActivityState,
  readableValue,
  summarizeActivities,
  toolResultBody,
} from "@/components/assistant-ui/utils/activity";
import {
  formatElapsed,
  taskLabel,
  taskTimingOf,
  useTaskElapsed,
} from "@/components/assistant-ui/utils/task";
import {
  ChevronRightIcon,
  WrenchIcon,
  ReasoningIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { LiveActivityLabel, useLiveActivity } from "./live-activity";
import { ShimmerLabel } from "./surfaces";
import { ActivityRow } from "./activity-row";
import { MarkdownReasoning } from "./markdown-text";
import { cn } from "@/lib/utils";

export type ToolCallPart = Extract<PartState, { type: "tool-call" }>;
type ReasoningPart = Extract<PartState, { type: "reasoning" }>;

/** How a tool call is named and drawn in the list. */
export type ToolPresentation = {
  title: string;
  icon?: ElementType | undefined;
  /** A short qualifier after the title, such as a line number. */
  detail?: string | undefined;
};

/** What the app supplies for the steps; every piece is optional. */
export type ActivitySource = {
  /** A completed turn may hide its steps while keeping their review actions visible. */
  hideSteps?: boolean | undefined;
  /** A delegated task can open a separate transcript. */
  taskRow?: (part: ToolCallPart, liveLabel?: string) => ReactNode;
  /** How a tool call is named and drawn. A call defaults to its tool name. */
  present?: ((part: ToolCallPart) => ToolPresentation) | undefined;
  /** An actionable result shown before the reply status. */
  result?: ((part: ToolCallPart) => ReactNode) | undefined;
};

/** Text and standalone tool cards split runs of compact operation summaries. */
export function ActivityGroup({
  indices,
  hideSteps,
  taskRow,
  present,
  result,
}: ActivitySource & { indices: readonly number[] }) {
  const parts = useAuiState((s) => s.message.parts);
  const phases: number[][] = [];
  let consecutive: number[] | undefined;
  for (const index of indices) {
    if (!isGroupableActivity(parts[index])) {
      phases.push([index]);
      consecutive = undefined;
    } else {
      if (!consecutive) {
        consecutive = [];
        phases.push(consecutive);
      }
      consecutive.push(index);
    }
  }
  return phases.map((phase) => (
    <ActivityPhase
      key={phase[0]}
      indices={phase}
      hideSteps={hideSteps}
      taskRow={taskRow}
      present={present}
      result={result}
    />
  ));
}

function ActivityPhase({
  indices,
  hideSteps,
  taskRow,
  present,
  result,
}: ActivitySource & { indices: readonly number[] }) {
  const { t, i18n } = useLingui();
  const parts = useAuiState((s) => s.message.parts);
  const live = useLiveActivity();
  const liveIndex = live?.index ?? -1;
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? indices.length === 1;
  const last = indices.at(-1) ?? -1;
  const inPhase = indices.includes(liveIndex);
  const previewIndex = inPhase
    ? liveIndex
    : live?.tailIndex === last
      ? last
      : -1;
  const preview = open ? undefined : parts[previewIndex];
  const activities: Activity[] = [];
  let representative: ToolCallPart | undefined;
  for (const index of indices) {
    const part = parts[index];
    if (part?.type !== "reasoning" && part?.type !== "tool-call") continue;
    activities.push({
      index,
      kind: activityKind(part),
      state: activityState(part),
    });
    if (!representative && part.type === "tool-call") representative = part;
  }
  const { counts, failed } = summarizeActivities(activities);
  const pieces: string[] = [];
  if (counts.read) pieces.push(t`查阅 ${counts.read} 次`);
  if (counts.run) pieces.push(t`执行 ${counts.run} 次`);
  if (counts.task) pieces.push(t`派发 ${counts.task} 个子任务`);
  const summary = pieces.join(i18n.locale === "zh" ? "，" : ", ") || t`思考`;
  const active = inPhase ? parts[liveIndex] : undefined;
  const toolPresentation = (part: ToolCallPart): ToolPresentation =>
    part.toolName === "task"
      ? {
          title: taskLabel(part.toolName, part.args),
          icon: present?.(part).icon,
        }
      : (present?.(part) ?? { title: part.toolName });
  let currentLabel: string | undefined;
  if (active?.type === "tool-call") {
    const { title } = toolPresentation(active);
    currentLabel =
      active.toolName === "task"
        ? t`正在处理子任务：${title}`
        : t`正在${title}`;
  } else if (active?.type === "reasoning") {
    currentLabel = t`正在思考…`;
  }
  const previewTool =
    preview?.type === "tool-call" ? toolPresentation(preview) : undefined;
  const title = preview
    ? (currentLabel ?? previewTool?.title ?? t`思考`)
    : summary;
  const iconTool = preview ?? representative;
  const Icon =
    iconTool?.type === "tool-call"
      ? (toolPresentation(iconTool).icon ?? WrenchIcon)
      : ReasoningIcon;
  const detail = previewTool?.detail;
  const [openSteps, setOpenSteps] = useState<ReadonlySet<number>>(
    () => new Set(),
  );

  const steps = (
    <ol
      data-slot="activity-list"
      aria-label={t`执行步骤`}
      className={cn(
        "py-0.5",
        indices.length > 1 && "ms-3 border-s border-border/70 ps-2",
      )}
    >
      {indices.map((index) => (
        <ActivityStep
          key={index}
          index={index}
          liveLabel={open && index === liveIndex ? currentLabel : undefined}
          open={openSteps.has(index)}
          onOpenChange={(next) => {
            if (next) setExpanded(true);
            setOpenSteps((previous) => {
              const steps = new Set(previous);
              if (next) steps.add(index);
              else steps.delete(index);
              return steps;
            });
          }}
          taskRow={taskRow}
          present={present}
        />
      ))}
    </ol>
  );

  return (
    <div
      data-slot="activity-group"
      className={cn("min-w-0 [overflow-anchor:none]", hideSteps && "contents")}
    >
      <Collapsible hidden={hideSteps} open={open} onOpenChange={setExpanded}>
        {indices.length > 1 && (
          <CollapsibleTrigger
            data-slot="activity-trigger"
            title={[title, detail].filter(Boolean).join(" · ")}
            className="group/activity flex w-fit max-w-full min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-ring"
          >
            {Icon && <Icon aria-hidden className="size-3.5 shrink-0" />}
            <span className="min-w-0 truncate">
              {!open && inPhase ? (
                <LiveActivityLabel>{currentLabel}</LiveActivityLabel>
              ) : (
                title
              )}
            </span>
            {detail && <span className="max-w-32 truncate">{detail}</span>}
            {failed > 0 && (
              <span className="shrink-0 text-warning-foreground">
                <Trans>{failed} 步失败</Trans>
              </span>
            )}
            <ChevronRightIcon
              aria-hidden
              className="size-3 shrink-0 transition-transform group-aria-expanded/activity:rotate-90 [@media(hover:hover)]:opacity-0 group-hover/activity:opacity-100 group-focus-visible/activity:opacity-100 motion-reduce:transition-none"
            />
          </CollapsibleTrigger>
        )}
        <CollapsibleContent>
          {indices.length > 1 ? (
            <ActivityScroll open={open && !hideSteps}>{steps}</ActivityScroll>
          ) : (
            steps
          )}
        </CollapsibleContent>
      </Collapsible>
      {result &&
        indices.map((index) => (
          <ActivityResult key={index} index={index} result={result} />
        ))}
    </div>
  );
}

/** Follow new rows until the reader scrolls up inside this particular group. */
function ActivityScroll({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const region = ref.current;
    const list = region?.firstElementChild;
    if (!open || !region || !list) return;
    let follow = true;
    let lastTop = region.scrollTop;
    const syncEdges = () => {
      region.toggleAttribute("data-above", region.scrollTop > 1);
      region.toggleAttribute(
        "data-below",
        region.scrollHeight - region.clientHeight - region.scrollTop > 1,
      );
      lastTop = region.scrollTop;
    };
    const onScroll = () => {
      follow =
        region.scrollHeight - region.clientHeight - region.scrollTop <= 2;
      syncEdges();
    };
    const onResize = () => {
      if (region.scrollTop < lastTop - 1) follow = false;
      if (follow && !region.contains(document.activeElement))
        region.scrollTop = region.scrollHeight;
      syncEdges();
    };
    region.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(onResize);
    observer.observe(region);
    observer.observe(list);
    onResize();
    return () => {
      observer.disconnect();
      region.removeEventListener("scroll", onScroll);
    };
  }, [open]);
  return (
    <section
      ref={ref}
      aria-label={t`执行步骤`}
      data-slot="activity-scroll"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard access to a nested scrolling region.
      tabIndex={0}
      className="aui-activity-scroll max-h-[min(26rem,48dvh)] overflow-y-auto rounded-sm [scrollbar-width:thin] focus-visible:outline-ring"
    >
      {children}
    </section>
  );
}

/** The footer belongs to the run. A tool finishing only settles that tool's row. */
export function ReplyActivityStatus({
  startedAtSeconds,
}: {
  startedAtSeconds?: number | null | undefined;
}) {
  const live = useLiveActivity();
  const { t } = useLingui();
  const startedAt = startedAtSeconds
    ? { startedAt: startedAtSeconds * 1000 }
    : undefined;
  const elapsed = useTaskElapsed(startedAt, Boolean(live?.running));
  if (!live?.running) return <SettledActivitySummary status={live?.progress} />;
  return (
    <div
      role="status"
      data-slot="reply-status"
      className="flex min-h-7 items-center gap-2 px-1.5 py-1 text-xs text-muted-foreground"
    >
      {live.progress || (
        <ShimmerLabel active={live.index < 0}>{t`工作中`}</ShimmerLabel>
      )}
      {elapsed !== undefined && (
        <span aria-hidden className="shrink-0 tabular-nums">
          {formatElapsed(Math.floor(elapsed / 1000) * 1000)}
        </span>
      )}
    </div>
  );
}

function SettledActivitySummary({ status }: { status?: ReactNode }) {
  const { t, i18n } = useLingui();
  const parts = useAuiState((s) => s.message.parts);
  const toolUIs = useAuiState((s) => s.tools.toolUIs);
  const activities = useMemo(
    () =>
      activitiesOf(parts, (name) => toolUIs?.[name]?.[0]?.standalone ?? false),
    [parts, toolUIs],
  );
  const { counts, failed, waiting } = summarizeActivities(activities);
  const elapsed = useSettledReplyElapsed(activities);
  if (!activities.length && !status) return null;
  const pieces = [];
  if (counts.reasoning) pieces.push(t`已思考 ${counts.reasoning} 次`);
  if (counts.read) pieces.push(t`已查看 ${counts.read} 项`);
  if (counts.run) pieces.push(t`已执行 ${counts.run} 步`);
  if (counts.task) pieces.push(t`已派发 ${counts.task} 个子任务`);
  return (
    <div
      data-slot="reply-status"
      className="flex min-h-7 min-w-0 items-center gap-2 px-1.5 text-xs text-muted-foreground"
    >
      {(waiting || failed > 0) && (
        <TriangleAlertIcon
          aria-hidden
          className="size-3.5 shrink-0 text-warning-foreground"
        />
      )}
      <span className="min-w-0 flex-1 truncate">
        {status ||
          (waiting
            ? t`等待你的回答`
            : pieces.join(i18n.locale === "zh" ? "，" : ", "))}
      </span>
      {failed > 0 && (
        <span className="shrink-0 text-warning-foreground">
          <Trans>{failed} 步失败</Trans>
        </span>
      )}
      {elapsed !== undefined && (
        <span className="shrink-0 tabular-nums">{formatElapsed(elapsed)}</span>
      )}
    </div>
  );
}

/** When the reply's activity started and, once all of it has ended, when it ended. */
function useSettledReplyElapsed(activities: readonly Activity[]) {
  const parts = useAuiState((s) => s.message.parts);
  return useMemo(() => {
    let startedAt: number | undefined;
    let completedAt: number | undefined;
    for (const { index } of activities) {
      const part = parts[index];
      if (part?.type !== "reasoning" && part?.type !== "tool-call") continue;
      const timing =
        part.type === "tool-call" ? taskTimingOf(part) : part.timing;
      if (!timing) continue;
      startedAt = Math.min(startedAt ?? timing.startedAt, timing.startedAt);
      if (timing.completedAt === undefined) return undefined;

      completedAt = Math.max(
        completedAt ?? timing.completedAt,
        timing.completedAt,
      );
    }
    return startedAt !== undefined && completedAt !== undefined
      ? Math.max(0, completedAt - startedAt)
      : undefined;
  }, [parts, activities]);
}

const ActivityStep: FC<{
  liveLabel?: string | undefined;
  index: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  taskRow: ActivitySource["taskRow"];
  present: ActivitySource["present"];
}> = ({ index, liveLabel, open, onOpenChange, taskRow, present }) => {
  const part = useAuiState((s) => s.message.parts[index]);
  if (part?.type !== "reasoning" && part?.type !== "tool-call") return null;
  const state = activityState(part);
  return (
    <li data-slot="activity-item" className="min-w-0">
      {part.type === "reasoning" ? (
        <ReasoningStep
          liveLabel={liveLabel}
          part={part}
          index={index}
          state={state}
          open={open}
          onOpenChange={onOpenChange}
        />
      ) : part.toolName === "task" && taskRow ? (
        taskRow(part, liveLabel)
      ) : (
        <ToolStep
          liveLabel={liveLabel}
          part={part}
          state={state}
          open={open}
          onOpenChange={onOpenChange}
          present={present}
        />
      )}
    </li>
  );
};

const ReasoningStep: FC<{
  liveLabel?: string | undefined;
  part: ReasoningPart;
  index: number;
  state: ActivityState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ part, liveLabel, index, state, open, onOpenChange }) => {
  const { t } = useLingui();
  const elapsedMs = useTaskElapsed(part.timing, state === "working");
  const text = part.text;
  return (
    <ActivityRow
      icon={ReasoningIcon}
      label={
        liveLabel ? <LiveActivityLabel>{liveLabel}</LiveActivityLabel> : t`思考`
      }
      state={state}
      elapsed={elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)}
      open={open}
      onOpenChange={onOpenChange}
    >
      {text ? (
        <div
          data-slot="activity-reasoning"
          className="text-muted-foreground text-xs [&_.aui-md]:text-xs"
        >
          <MessagePrimitive.PartByIndex
            index={index}
            components={{ Reasoning: MarkdownReasoning }}
          />
        </div>
      ) : null}
    </ActivityRow>
  );
};

const ToolStep: FC<{
  liveLabel?: string | undefined;
  part: ToolCallPart;
  state: ActivityState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  present: ActivitySource["present"];
}> = ({ part, liveLabel, state, open, onOpenChange, present }) => {
  const task = part.toolName === "task";
  const elapsedMs = useTaskElapsed(
    taskTimingOf(part),
    state === "working" || state === "waiting",
  );
  const shown = present?.(part) ?? { title: part.toolName };
  return (
    <ActivityRow
      toolCallId={part.toolCallId}
      icon={shown.icon}
      label={
        liveLabel ? (
          <LiveActivityLabel>{liveLabel}</LiveActivityLabel>
        ) : task ? (
          taskLabel(part.toolName, part.args)
        ) : (
          shown.title
        )
      }
      detail={task ? undefined : shown.detail}
      state={state}
      elapsed={elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)}
      open={open}
      onOpenChange={onOpenChange}
    >
      <ActivityFailure state={state} task={task} />
      {!task && <ToolDetail part={part} />}
    </ActivityRow>
  );
};

function ActivityFailure({
  state,
  task,
}: {
  state: ActivityState;
  task: boolean;
}) {
  const { t } = useLingui();
  if (state !== "failed" && state !== "cancelled") return null;
  return (
    <p
      role="status"
      data-slot="activity-failure"
      className={
        state === "cancelled"
          ? "text-muted-foreground text-xs"
          : "text-destructive text-xs"
      }
    >
      {state === "cancelled"
        ? task
          ? t`子任务已停止`
          : t`工具调用已取消`
        : task
          ? t`子任务失败`
          : t`工具调用失败`}
    </p>
  );
}

const ToolDetail: FC<{ part: ToolCallPart }> = ({ part }) => {
  const { t } = useLingui();
  const args = readableValue(part.argsText);
  const output = readableValue(toolResultBody(part));
  return (
    <>
      {args ? <DetailValue label={t`参数`}>{args}</DetailValue> : null}
      {output ? <DetailValue label={t`结果`}>{output}</DetailValue> : null}
    </>
  );
};

const DetailValue: FC<{ label: string; children: string }> = ({
  label,
  children,
}) => (
  <div className="min-w-0" data-slot="activity-value">
    <p className="text-muted-foreground text-xs font-medium">{label}</p>
    <pre className="bg-muted/50 text-foreground/90 whitespace-pre-wrap rounded-md p-2 font-mono text-xs wrap-anywhere">
      {children}
    </pre>
  </div>
);

const ActivityResult: FC<{
  index: number;
  result: (part: ToolCallPart) => ReactNode;
}> = ({ index, result }) => {
  const part = useAuiState((s) => s.message.parts[index]);
  if (part?.type !== "tool-call") return null;
  return result(part);
};
