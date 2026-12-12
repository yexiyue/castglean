// Adapted from assistant-ui registry: elements-task-card (bound lane).
"use client";

import {
  MessagePrimitive,
  ReadonlyThreadProvider,
  type ThreadMessage,
  ThreadPrimitive,
  type ToolCallMessagePart,
  type ToolCallMessagePartComponent,
  type ToolCallMessagePartStatus,
  useAuiState,
} from "@assistant-ui/react";
import { Trans } from "@lingui/react/macro";
import { type FC, type ReactNode, useState } from "react";
import {
  MarkdownReasoning,
  MarkdownText,
} from "@/components/assistant-ui/elements/markdown-text";
import { TaskCard } from "@/components/assistant-ui/elements/task-card";
import { ToolFallbackError } from "@/components/assistant-ui/elements/tool-fallback.aui";
import {
  formatElapsed,
  taskLabel,
  taskTimingOf,
  taskStateOf,
  useTaskElapsed,
} from "@/components/assistant-ui/utils/task";

/** A tool call that carries a nested conversation and has a known status. */
export type TaskPart = ToolCallMessagePart & {
  readonly messages: readonly ThreadMessage[];
  readonly status: ToolCallMessagePartStatus;
};

/**
 * The child's own tool calls render through the same tool renderer as the
 * parent thread, so a nested read or analysis looks identical one level down.
 * The transcript is read-only: a child cannot be answered from here.
 */
const NestedMessage: FC<{ tools: ToolCallMessagePartComponent }> = ({
  tools,
}) => {
  const role = useAuiState((s) => s.message.role);
  if (role !== "assistant") return null;
  return (
    <MessagePrimitive.Root
      data-slot="aui_task-transcript-message"
      data-role={role}
      className="min-w-0"
    >
      <MessagePrimitive.Parts
        components={{
          Text: MarkdownText,
          Reasoning: MarkdownReasoning,
          tools: { Fallback: tools },
        }}
      />
    </MessagePrimitive.Root>
  );
};

export function TaskTranscript({
  messages,
  tools,
}: {
  messages: readonly ThreadMessage[];
  tools: ToolCallMessagePartComponent;
}) {
  return (
    <ReadonlyThreadProvider messages={messages}>
      <ThreadPrimitive.Messages>
        {() => <NestedMessage tools={tools} />}
      </ThreadPrimitive.Messages>
    </ReadonlyThreadProvider>
  );
}

export const TaskCardLane: FC<{
  part: TaskPart;
  tools: ToolCallMessagePartComponent;
  /** Row-end controls beside the disclosure, outside its click target. */
  trailing?: ReactNode | undefined;
}> = ({ part, tools, trailing }) => {
  const elapsedMs = useTaskElapsed(
    taskTimingOf(part),
    taskStateOf(part) === "working",
  );
  const showError =
    part.status.type === "incomplete" &&
    part.status.error !== undefined &&
    part.status.error !== null;
  // A settled task's result is a `{"status": …}` receipt rather than content,
  // so only a failure is worth a result line; the transcript carries the rest.
  return (
    <TaskCard
      data-tool-call-id={part.toolCallId}
      label={taskLabel(part.toolName, part.args)}
      state={taskStateOf(part)}
      elapsed={elapsedMs === undefined ? undefined : formatElapsed(elapsedMs)}
      result={
        showError ? <ToolFallbackError status={part.status} /> : undefined
      }
      trailing={trailing}
    >
      {part.messages.length > 0 ? (
        <TaskTranscript messages={part.messages} tools={tools} />
      ) : undefined}
    </TaskCard>
  );
};

const TaskLane: FC<{
  index: number;
  tools: ToolCallMessagePartComponent;
  trailing?: (part: ToolCallMessagePart) => ReactNode;
}> = ({ index, tools, trailing }) => {
  const part = useAuiState((s) => s.message.parts[index]);
  if (part?.type !== "tool-call" || part.messages === undefined) return null;
  if (part.status === undefined) return null;
  return (
    <TaskCardLane
      part={{ ...part, messages: part.messages, status: part.status }}
      tools={tools}
      trailing={trailing?.(part)}
    />
  );
};

/**
 * Sibling delegations in call order. Later lanes fold behind a "show more"
 * control so a wide dispatch never floods one reply.
 */
export const TaskGroup: FC<{
  group: MessagePrimitive.GroupedParts.GroupPart;
  className?: string;
  tools: ToolCallMessagePartComponent;
  trailing?: (part: ToolCallMessagePart) => ReactNode;
}> = ({ group, className, tools, trailing }) => {
  const [visible, setVisible] = useState(4);
  const { indices } = group;
  if (indices.length === 0) return null;
  const shown = indices.slice(0, visible);
  const hidden = indices.length - shown.length;
  return (
    <div data-slot="aui_task-group" className={className}>
      {shown.map((index) => (
        <TaskLane key={index} index={index} tools={tools} trailing={trailing} />
      ))}
      {hidden > 0 && (
        <button
          type="button"
          data-slot="aui_task-group-more"
          onClick={() => setVisible((count) => count + 4)}
          className="text-muted-foreground hover:text-foreground w-fit ps-6 text-xs transition-colors"
        >
          <Trans>显示另外 {Math.min(hidden, 4)} 项</Trans>
        </button>
      )}
    </div>
  );
};
