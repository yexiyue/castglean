import { useMemo, useRef } from "react";
import type { Unstable_SlashCommand } from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { FollowupQueue } from "@/components/assistant-ui/thread/message-queue";
import { ModelSelector } from "@/components/assistant-ui/elements/model-selector";
import { ContextUsage } from "@/components/assistant-ui/input/context-usage";
import { ReasoningPicker } from "@/components/assistant-ui/input/reasoning-picker";
import { SessionInput } from "@/components/assistant-ui/input/session-input";
import { Button } from "@/components/ui/button";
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
  context,
  contextTitleForDraft,
  clearReference,
  onOpenSettings,
}: {
  draft: string;
  onDraftChange: (value: string, expected?: string) => void;
  assistant: ReturnType<typeof useWorkspaceAssistant>;
  commands: readonly Unstable_SlashCommand[];
  context: AssistantReference | undefined;
  contextTitleForDraft: string;
  clearReference: (reference: AssistantReference) => void;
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
  const run = ai.snapshot?.run;
  const { enabled: controlling, target } = ai.collaboration;
  const draftKey = useMemo(
    () => JSON.stringify([draft, context]),
    [draft, context],
  );
  const latestDraft = useRef({ session: ai.sessionId, draftKey, target });
  latestDraft.current = { session: ai.sessionId, draftKey, target };
  const pendingAdd = ai.messageQueue.pendingAdd;
  const quotedText = (text: string) =>
    context
      ? `${text}\n\n${t`原文引用`} · ${contextTitleForDraft}（chapter_id=${context.chapterId}, ${context.line + 1}）：\n${context.text}`
      : text;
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
      <FollowupQueue
        key={ai.sessionId}
        ai={ai}
        draftKey={draftKey}
        text={
          draft.trim() && context && !context.selection
            ? quotedText(draft)
            : draft
        }
        context={
          context && {
            chapterId: context.chapterId,
            selection: context.selection,
          }
        }
        showAdd={
          !!(pendingAdd || ai.active || ai.messageQueue.queue?.items.length) &&
          !target
        }
        requestReady={!requestUnavailable}
        onAdded={() => {
          const latest = latestDraft.current;
          if (
            latest.session === ai.sessionId &&
            !latest.target &&
            latest.draftKey !== draftKey
          )
            return;
          onDraftChange("", draft);
          if (context) clearReference(context);
        }}
      />
      <SessionInput
        focusToken={target?.focusToken ?? context}
        recipient={
          target && {
            title: target.task.title,
            onRemove: ai.collaboration.clearTarget,
          }
        }
        reference={
          context && {
            title: contextTitleForDraft,
            text: context.text,
            line: context.line,
            onRemove: () => clearReference(context),
          }
        }
        answering={(ai.snapshot?.interrupts.length ?? 0) > 0}
        answerTarget={`agent-answers-${ai.sessionId}`}
        label={t`工程问题或补充说明`}
        placeholder={
          controlling
            ? t`输入运行中的补充说明…`
            : t`输入问题，或输入 / 选择命令…`
        }
        commands={commands}
        value={draft}
        onChange={onDraftChange}
        disabled={
          (!target && pendingAdd?.draftKey === draftKey) ||
          (ai.active ? !controlling : requestUnavailable)
        }
        stopping={run?.status === "cancelling"}
        active={ai.active}
        activeSend={controlling}
        onStop={ai.stop}
        onSend={async (text) => {
          const sentContext = context;
          try {
            const message =
              context && (controlling || !context.selection)
                ? quotedText(text)
                : text;
            if (controlling) {
              await ai.collaboration.send(message);
            } else {
              await ai.send(message, false, context?.selection);
            }
          } catch {
            // useAiSession exposes the failure; keep this draft and reference.
            return;
          }
          onDraftChange("", text);
          if (sentContext) clearReference(sentContext);
        }}
        toolbar={
          <>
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
