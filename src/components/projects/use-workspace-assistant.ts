import { useLingui } from "@lingui/react/macro";
import { useState } from "react";
import { useAiSession } from "@/hooks/use-ai-session";
import {
  refreshLlmConnections,
  useLlmConnections,
} from "@/hooks/use-llm-connections";
import type { ModelBinding } from "@/lib/ai";
import type { FrozenExcerpt, ReasoningSetting } from "@/lib/bindings";
import { reasoningChoices } from "@/lib/reasoning";

/** Restores each session’s model and reasoning, and scopes consent to that binding. */
export function useWorkspaceAssistant({
  project,
  chapterId,
  audition,
  readOnly,
  prepareRevision,
}: {
  project: { id: string; revision: number };
  chapterId: string;
  audition?: FrozenExcerpt;
  readOnly: boolean;
  prepareRevision: () => Promise<number>;
}) {
  const { t } = useLingui();
  const { snapshot: configuration, failed } = useLlmConnections(!readOnly);
  const [fallbackSession, setFallbackSession] = useState<string | null>(null);
  const ai = useAiSession({
    projectId: project.id,
    title: t`工程会话`,
    binding,
    failureText: t`请求未完成，已有分析与修改保留。`,
    prepareRevision,
  });
  const storedConfiguration = ai.snapshot?.session.configuration;
  const preferred = ai.choice ?? storedConfiguration;
  const selection = preferred?.selection ?? configuration?.defaultModel;
  const effortKey = preferred?.reasoning ?? null;
  const reasoningFallback = fallbackSession === ai.sessionId;
  const models = (configuration?.connections ?? []).flatMap((c) =>
    c.models.map((m) => ({
      key: JSON.stringify([c.id, m.id]),
      selection: { connectionId: c.id, modelId: m.id },
      revision: c.revision,
      name: `${c.name} / ${m.name}`,
      short: m.name,
      connection: c.name,
      protocol: c.protocol,
      providerModelId: m.modelId,
      advertisedReasoning: m.advertisedReasoning,
      endpoint: c.endpoint,
    })),
  );
  const globalModel = models.find(
    (m) =>
      m.selection.connectionId === configuration?.defaultModel?.connectionId &&
      m.selection.modelId === configuration?.defaultModel?.modelId,
  );
  const restoring =
    ai.sessionKnown && !ai.snapshot && !ai.choice && !ai.readFailure;
  const selectedModel = restoring
    ? undefined
    : models.find(
        (m) =>
          m.selection.connectionId === selection?.connectionId &&
          m.selection.modelId === selection?.modelId,
      );
  // 当前模型支持的显式档位；不支持当前选择时回落默认（不静默提交非法档）。
  const effortChoices = selectedModel
    ? reasoningChoices(
        configuration?.reasoningCatalog,
        selectedModel.protocol,
        selectedModel.providerModelId,
        selectedModel.advertisedReasoning,
      )
    : [];
  const effectiveEffort =
    effortKey && effortChoices.includes(effortKey) ? effortKey : null;
  const needsModelConfirmation = !!(
    preferred &&
    selectedModel &&
    (preferred.revision !== selectedModel.revision ||
      effortKey !== effectiveEffort)
  );
  function binding(): ModelBinding | null {
    if (!selectedModel || needsModelConfirmation) return null;
    return {
      configuration: {
        selection: selectedModel.selection,
        revision: selectedModel.revision,
        ...(effectiveEffort ? { reasoning: effectiveEffort } : {}),
      },
      confirmRebind: false,
      expectedProjectRevision: project.revision,
      workspaceContext: {
        action: "auto",
        chapterId,
        ...(audition ? { audition } : {}),
      },
    };
  }
  function persist(
    model: (typeof models)[number],
    effort: ReasoningSetting | null,
    explicit: boolean,
  ) {
    const initialize = explicit && !configuration?.defaultModel;
    void ai
      .saveChoice(
        {
          selection: model.selection,
          revision: model.revision,
          ...(effort ? { reasoning: effort } : {}),
        },
        initialize,
      )
      .then(() => {
        if (initialize) void refreshLlmConnections().catch(() => {});
      });
  }
  function chooseModel(key: string) {
    const next = models.find((model) => model.key === key);
    if (!next) return;
    const allowed = reasoningChoices(
      configuration?.reasoningCatalog,
      next.protocol,
      next.providerModelId,
      next.advertisedReasoning,
    );
    const nextEffort =
      effortKey && allowed.includes(effortKey) ? effortKey : null;
    setFallbackSession(
      effortKey !== null && nextEffort === null ? ai.sessionId : null,
    );
    persist(next, nextEffort, true);
  }
  function chooseEffort(setting: ReasoningSetting | null) {
    if (!selectedModel || needsModelConfirmation) return;
    setFallbackSession(null);
    persist(selectedModel, setting, false);
  }
  const modelState: "error" | "loading" | "empty" | "choose" | "ready" =
    !configuration || restoring
      ? failed
        ? "error"
        : "loading"
      : !models.length
        ? "empty"
        : selectedModel
          ? "ready"
          : "choose";
  return {
    ai,
    modelState,
    modelSource: ai.choice
      ? t`本次选择`
      : storedConfiguration
        ? t`会话模型`
        : t`全局默认`,
    globalModel,
    missingModel: !!preferred && modelState === "choose",
    configuration,
    models,
    selectedModel,
    effortChoices,
    effectiveEffort,
    needsModelConfirmation,
    requestUnavailable:
      !!ai.snapshot?.interrupts.length ||
      !selectedModel ||
      ai.loading ||
      ai.readFailure ||
      needsModelConfirmation ||
      ai.pendingStart ||
      !!ai.recoveredStart,
    reasoningFallback,
    chooseModel,
    chooseEffort,
    confirmModel: () => {
      if (selectedModel) persist(selectedModel, effectiveEffort, false);
    },
  };
}
