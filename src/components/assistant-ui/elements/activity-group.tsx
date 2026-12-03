"use client";

import {
  type PartState,
  type ThreadMessage,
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
  activityState,
  type Activity,
  type ActivityState,
  type ActivitySummary,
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
  LoaderCircleIcon,
  ReasoningIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { ActivityRow } from "./activity-row";
import { MarkdownReasoning } from "./markdown-text";
import { ShimmerLabel } from "./surfaces";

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
  /** A subagent's transcript, drawn inside its row. */
  nested?: ((messages: readonly ThreadMessage[]) => ReactNode) | undefined;
  /** A nested transcript is read-only: nothing in it can be steered. */
  readOnly?: boolean | undefined;
  /** How a tool call is named and drawn. A call defaults to its tool name. */
  present?: ((part: ToolCallPart) => ToolPresentation) | undefined;
  /** A result entry that stands on its own; drawn after the list. */
  result?: ((part: ToolCallPart) => ReactNode) | undefined;
  /** Row-end controls of a subagent row. */
  trailing?: ((part: ToolCallPart) => ReactNode) | undefined;
};

/**
 * A reply's activity as one collapsible list: a summary line, the steps in
 * the order they happened, and the detail of one step opened in place.
 *
 * `group` is the run of activity the thread rendered this group for. The
 * list covers the whole reply, so only the run where the reply's first
 * activity lives draws it and the others draw nothing.
 */
export const ActivityGroup: FC<
  ActivitySource & {
    group: MessagePrimitive.GroupedParts.GroupPart;
  }
> = ({ group, nested, readOnly, present, result, trailing }) => {
  const parts = useAuiState((s) => s.message.parts);
  const toolUIs = useAuiState((s) => s.tools.toolUIs);
  const activities = useMemo(
    () =>
      activitiesOf(
        parts,
        (toolName) => toolUIs?.[toolName]?.[0]?.standalone ?? false,
      ),
    [parts, toolUIs],
  );
  if (activities.length === 0 || group.indices[0] !== activities[0].index)
    return null;
  return (
    <ActivityList
      activities={activities}
      nested={nested}
      readOnly={readOnly}
      present={present}
      result={result}
      trailing={trailing}
    />
  );
};

const ActivityList: FC<
  ActivitySource & { activities: readonly Activity[] }
> = ({ activities, nested, readOnly, present, result, trailing }) => {
  const running = useAuiState((s) => s.message.status?.type === "running");
  // A nested transcript made of nothing but steps has nothing else to show.
  const hasText = useAuiState((s) =>
    s.message.parts.some((part) => part.type === "text" && part.text !== ""),
  );
  const [open, setOpen] = useState(readOnly === true && !hasText);
  // One step is open at a time, so the list keeps a predictable height.
  const [openIndex, setOpenIndex] = useState<number | undefined>(undefined);
  const summary = useMemo(
    () => summarizeActivities(activities, running),
    [activities, running],
  );
  const timing = useReplyTiming(activities, summary.running);
  const elapsedMs = useTaskElapsed(timing, summary.running);
  const { i18n } = useLingui();

  return (
    <div data-slot="activity-group" className="min-w-0">
      <Collapsible
        data-slot="activity-disclosure"
        open={open}
        onOpenChange={setOpen}
      >
        <CollapsibleTrigger
          data-slot="activity-trigger"
          className="group/activity text-muted-foreground hover:text-foreground focus-visible:ring-ring flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-start text-xs outline-none focus-visible:ring-2"
        >
          <ActivityGlyph summary={summary} />
          <span
            data-slot="activity-summary"
            className="min-w-0 flex-1 truncate"
          >
            <ShimmerLabel
              key={`${summary.running}:${summary.current?.index ?? "between"}`}
              active={summary.running}
            >
              <ActivitySummaryText
                summary={summary}
                present={present}
                separator={i18n.locale === "zh" ? "，" : ", "}
              />
            </ShimmerLabel>
          </span>
          {elapsedMs !== undefined && (
            <span
              data-slot="activity-elapsed"
              className="shrink-0 tabular-nums opacity-80"
            >
              {formatElapsed(elapsedMs)}
            </span>
          )}
          <ChevronRightIcon
            aria-hidden
            className="size-3 shrink-0 opacity-70 transition-transform duration-200 group-aria-expanded/activity:rotate-90 motion-reduce:transition-none"
          />
        </CollapsibleTrigger>
        <CollapsibleContent
          data-slot="activity-list"
          className="max-h-[min(18rem,45dvh)] overflow-hidden [overflow-anchor:none] data-open:overflow-y-auto data-open:overscroll-contain data-open:[scrollbar-width:thin] data-[ending-style]:overflow-hidden data-[starting-style]:overflow-hidden"
        >
          <ul className="py-0.5">
            {activities.map((activity) => (
              <ActivityStep
                key={activity.index}
                index={activity.index}
                open={openIndex === activity.index}
                onOpenChange={(next) =>
                  setOpenIndex(next ? activity.index : undefined)
                }
                nested={nested}
                readOnly={readOnly}
                present={present}
                trailing={trailing}
              />
            ))}
          </ul>
        </CollapsibleContent>
      </Collapsible>
      {result && (
        <div
          data-slot="activity-results"
          className="flex min-w-0 flex-col gap-2 pt-2 empty:hidden"
        >
          {activities.map((activity) => (
            <ActivityResult
              key={activity.index}
              index={activity.index}
              result={result}
            />
          ))}
        </div>
      )}
    </div>
  );
};

/** A spinner while the reply is at work, a warning once something needs the user. */
function ActivityGlyph({ summary }: { summary: ActivitySummary }) {
  if (summary.running) {
    return (
      <LoaderCircleIcon
        aria-hidden
        data-slot="activity-glyph"
        className="text-muted-foreground size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
      />
    );
  }
  if (summary.waiting || summary.failed > 0) {
    return (
      <TriangleAlertIcon
        aria-hidden
        data-slot="activity-glyph"
        className="text-warning-foreground size-3.5 shrink-0"
      />
    );
  }
  return (
    <span
      aria-hidden
      data-slot="activity-glyph"
      className="size-3.5 shrink-0"
    />
  );
}

/**
 * What the assistant is doing now while the reply runs, and what it did
 * once the reply has ended.
 */
function ActivitySummaryText({
  summary,
  present,
  separator,
}: {
  summary: ActivitySummary;
  present: ((part: ToolCallPart) => ToolPresentation) | undefined;
  separator: string;
}) {
  const { t } = useLingui();
  const currentPart = useAuiState(
    (s) => s.message.parts[summary.current?.index ?? -1],
  );
  if (!summary.running && summary.waiting) {
    return (
      <span className="text-warning-foreground">
        <Trans>等待你的回答</Trans>
      </span>
    );
  }
  const pieces: string[] = [];
  if (summary.running) {
    let what = t`正在思考…`;
    if (currentPart?.type === "tool-call") {
      if (summary.current?.kind === "task") {
        const title = taskLabel(currentPart.toolName, currentPart.args);
        what = t`正在处理子任务：${title}`;
      } else {
        const title = (
          present?.(currentPart) ?? { title: currentPart.toolName }
        ).title;
        what = t`正在${title}`;
      }
    }
    pieces.push(
      summary.finished > 0 ? t`${what} · 已完成 ${summary.finished} 步` : what,
    );
  } else {
    const { counts } = summary;
    if (counts.reasoning > 0) pieces.push(t`已思考 ${counts.reasoning} 次`);
    if (counts.read > 0) pieces.push(t`已查看 ${counts.read} 项`);
    if (counts.run > 0) pieces.push(t`已执行 ${counts.run} 步`);
    if (counts.task > 0) pieces.push(t`已派发 ${counts.task} 个子任务`);
  }
  return (
    <>
      {pieces.join(separator)}
      {summary.failed > 0 && (
        <span className="text-warning-foreground">
          {pieces.length > 0 ? separator : null}
          <Trans>{summary.failed} 项未完成</Trans>
        </span>
      )}
    </>
  );
}

/** When the reply's activity started and, once all of it has ended, when it ended. */
function useReplyTiming(activities: readonly Activity[], running: boolean) {
  const parts = useAuiState((s) => s.message.parts);
  return useMemo(() => {
    let startedAt: number | undefined;
    let completedAt: number | undefined;
    let settled = true;
    for (const { index } of activities) {
      const part = parts[index];
      if (part?.type !== "reasoning" && part?.type !== "tool-call") continue;
      const timing = part.type === "tool-call" ? taskTimingOf(part) : part.timing;
      if (!timing) continue;
      startedAt = Math.min(startedAt ?? timing.startedAt, timing.startedAt);
      if (timing.completedAt === undefined) settled = false;
      else
        completedAt = Math.max(
          completedAt ?? timing.completedAt,
          timing.completedAt,
        );
    }
    if (startedAt === undefined) return undefined;
    return running || !settled
      ? { startedAt }
      : { startedAt, completedAt: completedAt ?? startedAt };
  }, [parts, activities, running]);
}

const ActivityStep: FC<{
  index: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nested: ActivitySource["nested"];
  readOnly: ActivitySource["readOnly"];
  present: ActivitySource["present"];
  trailing: ActivitySource["trailing"];
}> = ({ index, open, onOpenChange, nested, readOnly, present, trailing }) => {
  const item = useRef<HTMLLIElement>(null);
  const part = useAuiState((s) => s.message.parts[index]);
  // An opened step keeps its line where it is; the list scrolls to bring its
  // detail into view instead.
  useLayoutEffect(() => {
    if (!open || !item.current) return;
    const list = item.current.closest<HTMLElement>(
      '[data-slot="activity-list"]',
    );
    if (!list) return;
    const top =
      item.current.getBoundingClientRect().top -
      list.getBoundingClientRect().top;
    if (top < 0 || top > list.clientHeight / 2) list.scrollTop += top;
  }, [open]);
  if (part?.type !== "reasoning" && part?.type !== "tool-call") return null;
  const state = activityState(part);
  return (
    <li ref={item} data-slot="activity-item" className="min-w-0">
      {part.type === "reasoning" ? (
        <ReasoningStep
          part={part}
          index={index}
          state={state}
          open={open}
          onOpenChange={onOpenChange}
        />
      ) : (
        <ToolStep
          part={part}
          state={state}
          open={open}
          onOpenChange={onOpenChange}
          nested={nested}
          readOnly={readOnly}
          present={present}
          trailing={trailing}
        />
      )}
    </li>
  );
};

const ReasoningStep: FC<{
  part: ReasoningPart;
  index: number;
  state: ActivityState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}> = ({ part, index, state, open, onOpenChange }) => {
  const { t } = useLingui();
  const elapsedMs = useTaskElapsed(part.timing, state === "working");
  const text = part.text;
  return (
    <ActivityRow
      icon={ReasoningIcon}
      label={t`思考`}
      state={state}
      elapsed={elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)}
      open={open}
      onOpenChange={onOpenChange}
    >
      {text ? (
        <div
          data-slot="activity-reasoning"
          className="text-muted-foreground max-h-64 overflow-y-auto text-xs [&_.aui-md]:text-xs"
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
  part: ToolCallPart;
  state: ActivityState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  nested: ActivitySource["nested"];
  readOnly: ActivitySource["readOnly"];
  present: ActivitySource["present"];
  trailing: ActivitySource["trailing"];
}> = ({
  part,
  state,
  open,
  onOpenChange,
  nested,
  readOnly,
  present,
  trailing,
}) => {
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
      label={task ? taskLabel(part.toolName, part.args) : shown.title}
      detail={task ? undefined : shown.detail}
      state={state}
      elapsed={elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)}
      open={open}
      onOpenChange={onOpenChange}
      trailing={task && !readOnly ? trailing?.(part) : undefined}
    >
      <ActivityFailure state={state} task={task} />
      {task ? (
        part.messages && part.messages.length > 0 && nested ? (
          nested(part.messages)
        ) : null
      ) : (
        <ToolDetail part={part} />
      )}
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
    <pre className="bg-muted/50 text-foreground/90 max-h-64 overflow-auto rounded-md p-2 font-mono text-xs wrap-anywhere">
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
