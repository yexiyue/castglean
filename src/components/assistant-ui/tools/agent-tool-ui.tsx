import {
  MessagePartPrimitive,
  MessagePrimitive,
  type ToolCallMessagePartComponent,
  type ToolCallMessagePartProps,
} from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useContext } from "react";
import { MarkdownText } from "@/components/assistant-ui/elements/markdown-text";
import {
  TaskCard,
  type TaskCardState,
} from "@/components/assistant-ui/elements/task-card";
import { ToolFallback } from "@/components/assistant-ui/elements/tool-fallback.aui";
import { AgentResult } from "@/components/assistant-ui/tools/agent-result";
import {
  DomainToolCard,
  domainToolNames,
} from "@/components/assistant-ui/tools/domain-tool-card";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { toolPresentation } from "@/components/assistant-ui/tools/tool-presentation";
import { parseToolResult } from "@/components/assistant-ui/tools/tool-result";

import { Button } from "@/components/ui/button";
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

function DelegatedTask({ part }: { part: ToolCallMessagePartProps }) {
  const { args, isError, messages, result, status } = part;
  const { t } = useLingui();
  const outcome =
    result && typeof result === "object" && "status" in result
      ? result.status
      : null;
  const state: TaskCardState =
    outcome === "interrupted"
      ? "cancelled"
      : isError || outcome === "failed"
        ? "failed"
        : outcome === "completed"
          ? "done"
          : status?.type === "running"
            ? "working"
            : "waiting";
  return (
    <TaskCard
      label={
        typeof args.description === "string" ? args.description : t`子任务`
      }
      state={state}
    >
      {messages?.some((message) => message.content.length > 0) && (
        <MessagePartPrimitive.Messages>
          {({ message }) =>
            message.role === "assistant" && (
              <MessagePrimitive.Parts>
                {({ part }) => {
                  if (part.type === "text") return <MarkdownText />;
                  if (part.type === "tool-call")
                    return <AgentToolUI {...part} />;
                  return null;
                }}
              </MessagePrimitive.Parts>
            )
          }
        </MessagePartPrimitive.Messages>
      )}
    </TaskCard>
  );
}

/** Renders host tool calls through Thread's tool slot. */
export const AgentToolUI: ToolCallMessagePartComponent = (part) => {
  const { t } = useLingui();
  if (part.toolName === "task") return <DelegatedTask part={part} />;
  if (domainToolNames.includes(part.toolName))
    return <DomainToolCard {...part} />;

  const { title, icon, detail } = toolPresentation(part.toolName);
  const line = part.args.line;
  const pattern = part.args.pattern;
  const summary =
    part.toolName === "read_context" && typeof line === "number"
      ? t`第 ${line + 1} 行`
      : part.toolName === "search_headings" && typeof pattern === "string"
        ? pattern
        : detail;
  return (
    <ToolFallback
      {...stripFailedToolBody(part)}
      presentation={{ title: t(title), icon, detail: summary }}
    />
  );
};

export const SplitProposalTool: ToolCallMessagePartComponent = (part) => {
  const context = useContext(DomainToolContext);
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
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {part.status?.type === "running" ? (
        <Trans>正在提交分章方案…</Trans>
      ) : (
        <Trans>分章方案未能提交。</Trans>
      )}
    </p>
  );
};

export const DelegatedAnalysisTool: ToolCallMessagePartComponent = (part) => {
  const context = useContext(DomainToolContext);
  if (part.isError) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <Trans>章节分析未能完成。</Trans>
      </p>
    );
  }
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
  const result = part.isError
    ? undefined
    : selectionAttributionSuggestion.safeParse(
        parseToolResult(part.result)?.output,
      );
  if (
    !result?.success ||
    result.data.target.source.projectId !== context?.projectId
  ) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {part.status?.type === "running" ? (
          <Trans>正在生成归属建议…</Trans>
        ) : (
          <Trans>未能生成选区归属建议。</Trans>
        )}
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
    <div
      className="space-y-2 rounded-md border p-3 text-sm"
      data-slot="selection-attribution-suggestion"
    >
      <p className="font-medium">
        <Trans>AI 建议归属</Trans>
      </p>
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
    </div>
  );
};
