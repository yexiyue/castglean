import type {
  ToolCallMessagePartComponent,
  ToolCallMessagePartProps,
} from "@assistant-ui/react";
import { useLingui } from "@lingui/react/macro";
import { useContext, useEffect, useState } from "react";
import {
  ToolFallbackContent,
  ToolFallbackError,
  ToolFallbackRoot,
  ToolFallbackTrigger,
} from "@/components/assistant-ui/elements/tool-fallback.aui";
import { AgentResult } from "@/components/assistant-ui/tools/agent-result";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { toolPresentation } from "@/components/assistant-ui/tools/tool-presentation";
import { parseToolResult } from "@/components/assistant-ui/tools/tool-result";

export const domainToolNames: readonly string[] = [
  "analyze_chapter",
  "cast_voices",
];

export const DomainToolCard: ToolCallMessagePartComponent = ({
  toolName,
  status,
  isError,
  result,
  argsText,
}) => {
  const { t } = useLingui();
  const { title, icon } = toolPresentation(toolName);
  const isRequiresAction = status?.type === "requires-action";
  const [open, setOpen] = useState(isRequiresAction);
  useEffect(() => {
    if (isRequiresAction) setOpen(true);
  }, [isRequiresAction]);
  return (
    <>
      <ToolFallbackRoot open={open} onOpenChange={setOpen}>
        <ToolFallbackTrigger
          toolName={toolName}
          presentation={{ title: t(title), icon }}
          status={status}
          isError={isError}
        />
        <ToolFallbackContent>
          <ToolFallbackError status={status} />
          {argsText ? (
            <pre className="font-mono text-xs leading-relaxed wrap-anywhere text-muted-foreground">
              {argsText}
            </pre>
          ) : null}
        </ToolFallbackContent>
      </ToolFallbackRoot>
      <DomainToolResult result={result} isError={isError} />
    </>
  );
};

export function DomainToolResult({
  result,
  isError,
}: Pick<ToolCallMessagePartProps, "result" | "isError">) {
  const context = useContext(DomainToolContext);
  const reference = isError ? undefined : parseToolResult(result)?.reference;
  if (!reference || !context) return null;
  return (
    <AgentResult
      projectId={context.projectId}
      version={context.version}
      reference={reference}
      onReview={context.onReview}
    />
  );
}
