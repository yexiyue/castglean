import type { Unstable_SlashCommand } from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { ModelSelector } from "@/components/assistant-ui/elements/model-selector";
import { ContextUsage } from "@/components/assistant-ui/input/context-usage";
import { ReasoningPicker } from "@/components/assistant-ui/input/reasoning-picker";
import { SessionInput } from "@/components/assistant-ui/input/session-input";
import { Button } from "@/components/ui/button";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import type { SelectionAttributionTarget } from "@/lib/bindings";
import type { useWorkspaceAssistant } from "./use-workspace-assistant";

export type AssistantReference = {
  chapterId: string;
  line: number;
  text: string;
  selection?: SelectionAttributionTarget;
};

export function WorkspaceAssistantComposer({
  draft,
  onDraftChange,
  assistant,
  commands,
  characterCenter,
  context,
  contextTitleForDraft,
  clearReference,
  onOpenSettings,
}: {
  draft: string;
  onDraftChange: (value: string, expected?: string) => void;
  assistant: ReturnType<typeof useWorkspaceAssistant>;
  commands: readonly Unstable_SlashCommand[];
  characterCenter: boolean;
  context: AssistantReference | undefined;
  contextTitleForDraft: string;
  clearReference: (sessionId: string, reference: AssistantReference) => void;
  onOpenSettings: (returnFocusTo?: HTMLElement) => void;
}) {
  const { t } = useLingui();
  const {
    ai,
    configuration,
    models,
    selectedModel,
    effortChoices,
    effectiveEffort,
    needsModelConfirmation,
    requestUnavailable,
    reasoningFallback,
    chooseModel,
    chooseEffort,
    confirmModel,
  } = assistant;
  const [destination, setDestination] = useState<{ run: string; id: string }>();
  const run = ai.snapshot?.run;
  const controlling =
    run?.status === "running" &&
    run.workspaceContext?.action === "auto" &&
    !run.workspaceContext.selection;
  const children = controlling
    ? (ai.snapshot?.records
        .filter((record) => record.runId === run.id)
        .flatMap((record) => record.subagents ?? []) ?? [])
    : [];
  const target =
    destination?.run === run?.id
      ? children.find((child) => child.id === destination?.id)
      : undefined;
  const draftPlaceholder = characterCenter
    ? t`询问角色音色，或输入 / 选择音色任务…`
    : t`询问原文，或输入 / 选择章节任务…`;
  return (
    <div className="flex flex-col gap-2 pb-3">
      {needsModelConfirmation ? (
        <div role="alert" className="flex items-center gap-2 py-1 text-xs">
          <span className="min-w-0 flex-1">
            <Trans>
              模型配置已变化，确认后使用 {selectedModel?.name} 继续。
            </Trans>
            <span className="block break-all text-muted-foreground">
              {selectedModel?.endpoint}
            </span>
          </span>
          <Button size="sm" variant="outline" onClick={confirmModel}>
            <Trans>确认使用</Trans>
          </Button>
        </div>
      ) : null}
      <SessionInput
        focusToken={context}
        reference={
          context && {
            title: contextTitleForDraft,
            text: context.text,
            line: context.line,
            onRemove: () => clearReference(ai.sessionId, context),
          }
        }
        answering={(ai.snapshot?.interrupts.length ?? 0) > 0}
        answerTarget={`agent-answers-${ai.sessionId}`}
        label={t`工程问题或补充说明`}
        placeholder={
          controlling
            ? t`输入运行中的补充说明…`
            : draftPlaceholder
        }
        commandLabel={characterCenter ? t`音色任务` : t`章节任务`}
        commands={commands}
        value={draft}
        onChange={onDraftChange}
        disabled={ai.active ? !controlling : requestUnavailable}
        stopping={run?.status === "cancelling"}
        active={ai.active}
        activeSend={controlling}
        stopText={target ? t`停止所选子任务` : undefined}
        stopDisabled={!!target && target.state !== "running"}
        onStop={async () => {
          if (!target) return ai.stop();
          try {
            await ai.controlAgent(target.id, { kind: "stop" });
          } catch {
            // The session shows the command failure.
          }
        }}
        onSend={async (text) => {
          const id = ai.sessionId;
          const sentContext = context;
          try {
            const message =
              context && (controlling || !context.selection)
                ? `${text}\n\n${t`原文引用`} · ${contextTitleForDraft}（chapter_id=${context.chapterId}, ${context.line + 1}）：\n${context.text}`
                : text;
            if (controlling) {
              await ai.controlAgent(target?.id ?? null, {
                kind: "message",
                text: message,
              });
            } else {
              await ai.send(message, false, context?.selection);
            }
          } catch {
            // useAiSession exposes the failure; keep this draft and reference.
            return;
          }
          onDraftChange("", text);
          if (sentContext) clearReference(id, sentContext);
        }}
        toolbar={
          <>
            {children.length > 0 && run ? (
              <NativeSelect
                size="sm"
                className="max-w-32 min-w-0"
                aria-label={t`补充说明的接收者`}
                value={target?.id ?? ""}
                onChange={(event) =>
                  setDestination({ run: run.id, id: event.target.value })
                }
              >
                <NativeSelectOption value="">{t`主助手`}</NativeSelectOption>
                {children.map((child) => (
                  <NativeSelectOption key={child.id} value={child.id}>
                    {child.title}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : null}
            <ModelSelector
              note={
                reasoningFallback
                  ? t`所选模型不支持原思考档位，已跟随模型默认。`
                  : undefined
              }
              models={models}
              value={selectedModel?.key ?? ""}
              onValueChange={chooseModel}
              label={t`下次请求使用的模型`}
              onOpenSettings={(returnFocusTo) => onOpenSettings(returnFocusTo)}
            />
            <ReasoningPicker
              choices={effortChoices}
              value={effectiveEffort}
              onChange={chooseEffort}
              label={t`思考强度`}
            />
            <ContextUsage
              snapshot={ai.snapshot}
              configuration={configuration}
              compactDisabled={
                !ai.snapshot?.messages.length || ai.active || requestUnavailable
              }
              onCompact={ai.compactContext}
            />
          </>
        }
      />
    </div>
  );
}
