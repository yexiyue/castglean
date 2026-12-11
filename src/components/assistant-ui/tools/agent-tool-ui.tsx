import type {
  ToolCallMessagePartComponent,
  ToolCallMessagePartProps,
} from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useContext } from "react";
import {
  LiveActivityLabel,
  useLiveActivity,
} from "@/components/assistant-ui/elements/live-activity";
import { TaskCard } from "@/components/assistant-ui/elements/task-card";
import { TaskCardLane } from "@/components/assistant-ui/elements/task-card.aui";
import { ToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import { AgentResult } from "@/components/assistant-ui/tools/agent-result";
import {
  DomainToolCard,
  domainToolNames,
} from "@/components/assistant-ui/tools/domain-tool-card";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { toolPresentation } from "@/components/assistant-ui/tools/tool-presentation";
import { parseToolResult } from "@/components/assistant-ui/tools/tool-result";
import { taskStateOf } from "@/components/assistant-ui/utils/task";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { selectionAttributionSuggestion } from "@/lib/projects/selection-attribution";

/**
 * Failed tool calls never show their response body: provider errors may echo
 * request payloads. The trigger still surfaces the failure state.
 */
export function stripFailedToolBody<T extends ToolCallMessagePartProps>(
  part: T,
): T {
  return part.isError ? { ...part, result: undefined } : part;
}

/** A `task` call without a nested conversation yet still shows its outcome. */
const DelegatedTask: ToolCallMessagePartComponent = (part) => {
  const { t } = useLingui();
  return (
    <TaskCard
      data-tool-call-id={part.toolCallId}
      label={
        typeof part.args.description === "string"
          ? part.args.description
          : t`子任务`
      }
      state={taskStateOf(part)}
    />
  );
};

/** Renders host tool calls through Thread's tool slot. */
export const AgentToolUI: ToolCallMessagePartComponent = (part) => {
  const present = useAgentToolPresentation();
  if (part.toolName === "task")
    return part.messages === undefined ? (
      <DelegatedTask {...part} />
    ) : (
      <TaskCardLane
        part={{ ...part, messages: part.messages }}
        tools={AgentToolUI}
      />
    );
  if (domainToolNames.includes(part.toolName))
    return <DomainToolCard {...part} />;

  return (
    <ToolFallback {...stripFailedToolBody(part)} presentation={present(part)} />
  );
};

export function useAgentToolPresentation() {
  const { t } = useLingui();
  return (part: Pick<ToolCallMessagePartProps, "toolName" | "args">) => {
    const { title, icon, detail } = toolPresentation(part.toolName);
    const { line, pattern } = part.args;
    let summary = detail;
    if (part.toolName === "read_context" && typeof line === "number")
      summary = t`第 ${line + 1} 行`;
    if (part.toolName === "search_headings" && typeof pattern === "string")
      summary = pattern;
    return { title: t(title), icon, detail: summary };
  };
}

function StandaloneActivity({
  part,
  label,
}: {
  part: ToolCallMessagePartProps;
  label: string;
}) {
  const toolCallId = useLiveActivity()?.toolCallId;
  const { icon: Icon } = toolPresentation(part.toolName);
  return (
    <p
      role="status"
      className="flex min-w-0 items-center gap-2 px-1.5 py-1 text-xs text-muted-foreground"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {toolCallId === part.toolCallId ? (
          <LiveActivityLabel>{label}</LiveActivityLabel>
        ) : (
          label
        )}
      </span>
    </p>
  );
}

export const ListenToChapterTool: ToolCallMessagePartComponent = (part) => {
  const { t } = useLingui();
  return taskStateOf(part) === "working" ? (
    <StandaloneActivity part={part} label={t`正在准备章节音频…`} />
  ) : null;
};

export const SplitProposalTool: ToolCallMessagePartComponent = (part) => {
  const context = useContext(DomainToolContext);
  const { t } = useLingui();
  const reference = part.isError
    ? undefined
    : parseToolResult(part.result)?.reference;
  if (reference?.kind === "chapter_split_proposal" && context) {
    return (
      <AgentResult
        projectId={context.projectId}
        version={context.version}
        onReview={context.onReview}
        reference={reference}
      />
    );
  }
  if (taskStateOf(part) === "working")
    return <StandaloneActivity part={part} label={t`正在提交分章方案…`} />;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      <Trans>分章方案未能提交。</Trans>
    </p>
  );
};

export const DelegatedAnalysisTool: ToolCallMessagePartComponent = (part) => {
  const context = useContext(DomainToolContext);
  const { t } = useLingui();
  if (part.isError) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>章节分析未能完成。</Trans>
      </p>
    );
  }
  if (taskStateOf(part) === "working")
    return <StandaloneActivity part={part} label={t`正在分析章节…`} />;
  const reference = parseToolResult(part.result)?.reference;
  if (!context || reference?.kind !== "chapter_analysis") return null;
  return (
    <AgentResult
      projectId={context.projectId}
      version={context.version}
      onReview={context.onReview}
      reference={reference}
    />
  );
};

export const SelectionAttributionTool: ToolCallMessagePartComponent = (
  part,
) => {
  const context = useContext(DomainToolContext);
  const { t } = useLingui();
  const result = part.isError
    ? undefined
    : selectionAttributionSuggestion.safeParse(
        parseToolResult(part.result)?.output,
      );
  if (
    !result?.success ||
    result.data.target.source.projectId !== context?.projectId
  ) {
    if (taskStateOf(part) === "working")
      return <StandaloneActivity part={part} label={t`正在生成归属建议…`} />;
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>未能生成选区归属建议。</Trans>
      </p>
    );
  }
  const suggestion = result.data;
  const inChapter =
    suggestion.target.source.chapterId === context.selectionChapterId;
  const speaker = suggestion.speaker;
  const name =
    speaker?.type === "new"
      ? speaker.name
      : speaker?.type === "existing"
        ? context.targetName?.({
            kind: "character",
            character_id: speaker.character_id,
          })
        : undefined;
  return (
    <Card
      size="sm"
      variant="muted"
      data-slot="selection-attribution-suggestion"
    >
      <CardHeader>
        <CardTitle className="font-semibold">
          <Trans>AI 建议归属</Trans>
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {suggestion.speaker?.type === "narrator" && (
          <p>
            <Trans>旁白</Trans>
          </p>
        )}
        {name && <p>{name}</p>}
        <p className="wrap-break-word text-muted-foreground">
          {suggestion.reason}
        </p>
        {inChapter && context.onReviewSelection ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => context.onReviewSelection?.(suggestion)}
          >
            <Trans>核对选区归属</Trans>
          </Button>
        ) : (
          <p className="text-xs text-muted-foreground">
            <Trans>返回原章节可核对这条建议。</Trans>
          </p>
        )}
      </CardContent>
    </Card>
  );
};
