import type { Unstable_SlashCommand } from "@assistant-ui/react";
import { Trans, useLingui } from "@lingui/react/macro";
import { ModelSelector } from "@/components/assistant-ui/elements/model-selector";
import { ContextUsage } from "@/components/assistant-ui/input/context-usage";
import { ReasoningPicker } from "@/components/assistant-ui/input/reasoning-picker";
import { SessionInput } from "@/components/assistant-ui/input/session-input";
import { FollowupQueue } from "@/components/assistant-ui/thread/message-queue";
import { IntegrationPlugIcon, RefreshCwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { refreshLlmConnections } from "@/hooks/use-llm-connections";
import type { SelectionAttributionTarget } from "@/lib/bindings";
import { listeningFailure, listeningRecovery } from "@/lib/listening-status";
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
  clearReference: (sessionId: string, reference: AssistantReference) => void;
  onOpenSettings: (returnFocusTo?: HTMLElement) => void;
}) {
  const { t, i18n } = useLingui();
  const {
    ai,
    configuration,
    models,
    modelState,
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
  const failure =
    run?.status === "failed" &&
    run.error &&
    run.workspaceContext?.action === "analyze"
      ? `analysis_${run.error}`
      : null;
  const defaultModel = assistant.globalModel;
  const { enabled: controlling, target } = ai.collaboration;
  let placeholder = t`提问，或按 / 选命令…`;
  if (controlling) placeholder = t`输入运行中的补充说明…`;
  else if (!selectedModel || requestUnavailable || ai.active)
    placeholder = t`写下问题…`;
  const quotedText = (text: string) =>
    context
      ? `${text}\n\n${t`原文引用`} · ${contextTitleForDraft}（chapter_id=${context.chapterId}, ${context.line + 1}）：\n${context.text}`
      : text;
  return (
    <div className="flex flex-col gap-2 pb-3">
      {failure && (
        <div role="alert" className="flex flex-wrap items-center gap-1 text-xs">
          {listeningFailure(failure, i18n)}
          {listeningRecovery(failure) === "connection" && (
            <Button
              size="sm"
              variant="outline"
              onClick={(event) => onOpenSettings(event.currentTarget)}
            >
              <Trans>服务连接</Trans>
            </Button>
          )}
        </div>
      )}
      {ai.choiceSaveFailed ? (
        <div role="alert" className="text-xs text-destructive">
          {ai.defaultSaveFailed ? (
            <Trans>会话选择已保存，未能设置默认模型。</Trans>
          ) : (
            <Trans>未能保存会话偏好。</Trans>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              void ai
                .retryChoice()
                .then(() => refreshLlmConnections())
                .catch(() => {})
            }
          >
            <Trans>重试</Trans>
          </Button>
        </div>
      ) : assistant.missingModel ? (
        <div role="status" className="text-xs text-muted-foreground">
          <Trans>本会话原来的模型已不可用，请重新选择。</Trans>
          {defaultModel && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => chooseModel(defaultModel.key)}
            >
              <Trans>使用全局默认模型</Trans> · {defaultModel.name}
            </Button>
          )}
        </div>
      ) : null}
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
          !!(ai.active || ai.messageQueue.queue?.items.length) && !target
        }
        requestReady={!requestUnavailable}
        onAdded={() => {
          onDraftChange("", draft);
          if (context) clearReference(ai.sessionId, context);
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
            onRemove: () => clearReference(ai.sessionId, context),
          }
        }
        label={t`工程问题或补充说明`}
        placeholder={placeholder}
        commands={commands}
        value={draft}
        onChange={onDraftChange}
        disabled={ai.active ? !controlling : requestUnavailable}
        stopping={run?.status === "cancelling"}
        active={ai.active}
        activeSend={controlling}
        onStop={ai.stop}
        onSend={async (text) => {
          const id = ai.sessionId;
          const sentContext = context;
          try {
            const message =
              context && (controlling || !context.selection)
                ? quotedText(text)
                : text;
            if (controlling) {
              await ai.collaboration.send(message);
            } else {
              await ai.send(message, "message", context?.selection);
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
            {modelState === "loading" ? (
              <span
                role="status"
                className="px-2 text-xs text-muted-foreground"
              >
                <Trans>正在读取模型…</Trans>
              </span>
            ) : modelState === "error" ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => void refreshLlmConnections().catch(() => {})}
              >
                <RefreshCwIcon aria-hidden />
                <Trans>重新读取模型</Trans>
              </Button>
            ) : modelState === "empty" ? (
              <Button
                size="sm"
                variant="secondary"
                data-settings-opener="assistant-model"
                onClick={(event) => onOpenSettings(event.currentTarget)}
              >
                <IntegrationPlugIcon aria-hidden />
                <Trans>配置助手模型</Trans>
              </Button>
            ) : (
              <ModelSelector
                note={
                  reasoningFallback
                    ? t`所选模型不支持原思考档位，已跟随模型默认。`
                    : selectedModel
                      ? assistant.modelSource
                      : undefined
                }
                models={models}
                value={selectedModel?.key ?? ""}
                onValueChange={chooseModel}
                label={t`下次请求使用的模型`}
                onOpenSettings={onOpenSettings}
              />
            )}
            <ReasoningPicker
              choices={needsModelConfirmation ? [] : effortChoices}
              value={effectiveEffort}
              onChange={chooseEffort}
              label={t`思考强度`}
            />
            {(selectedModel || run) && (
              <ContextUsage
                snapshot={ai.snapshot}
                configuration={configuration}
                compactDisabled={
                  !ai.snapshot?.messages.length ||
                  ai.active ||
                  requestUnavailable
                }
                onCompact={ai.compactContext}
              />
            )}
          </>
        }
      />
    </div>
  );
}
