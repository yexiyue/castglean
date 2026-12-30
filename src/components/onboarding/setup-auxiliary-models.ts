import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { useModelResources } from "@/hooks/use-model-resources";
import { setupAuxiliaryModel } from "@/lib/clone-analytics";
import {
  findModel,
  type ModelEntry,
  modelId,
  type PrepareOutcome,
  transcriptionModels,
} from "@/lib/models";
import { captureAnalyticsEvent, currentCloneEpoch } from "@/lib/telemetry";

type Item = { entry: ModelEntry; title: string; summary?: string };
type Resource = Pick<ModelEntry, "backend" | "model" | "resource">;

export function recordAuxiliaryViews(
  items: readonly { entry: Resource }[],
  viewed: Set<string>,
  firstRun: boolean,
) {
  for (const { entry } of items) {
    const fields = setupAuxiliaryModel(modelId(entry));
    if (!fields || viewed.has(fields.model)) continue;
    // Consume even when opted out. A catalog refresh must never replay a view.
    viewed.add(fields.model);
    captureAnalyticsEvent("setup_auxiliary_model_viewed", {
      ...fields,
      first_run: firstRun,
      ready: entry.resource === "Ready",
    });
  }
}

/** Bind the acknowledgement to one user-opened dialog and its consent period. */
export function auxiliaryPreparationReporter(
  entry: Resource,
  firstRun: boolean,
) {
  const fields = setupAuxiliaryModel(modelId(entry));
  if (!fields || entry.resource === "Ready") return;
  const epoch = currentCloneEpoch();
  if (epoch === null) return;
  let handled = false;
  return (outcome: PrepareOutcome) => {
    if (handled) return;
    handled = true;
    if (outcome !== "Started" || epoch !== currentCloneEpoch()) return;
    captureAnalyticsEvent("setup_auxiliary_model_requested", {
      ...fields,
      first_run: firstRun,
      ready: false,
    });
  };
}

/** Only offer these resources. The shared catalog owns availability, size and progress. */
export function useSetupAuxiliaryModels(visible: boolean, firstRun: boolean) {
  const { t } = useLingui();
  const { entries } = useModelResources("analysis");
  function item(
    model: string | ModelEntry | undefined,
    title: string,
    summary?: string,
  ): Item[] {
    const entry = typeof model === "string" ? findModel(entries, model) : model;
    return entry?.available_devices.length ? [{ entry, title, summary }] : [];
  }

  const { recommended } = transcriptionModels(entries);
  const comparison = [
    ...item("voice-analysis/speaker-ecapa", t`声线特征提取`),
    ...item("voice-analysis/speaker-centers", t`真人声线特征库`),
  ];
  const groups = [
    {
      title: t`音色克隆`,
      items: [
        ...item(
          "dialogue/bandit-v2-speech",
          t`提取人声`,
          t`减弱参考录音中的背景音乐。`,
        ),
        ...item(recommended, t`语音转写`, t`自动生成逐字稿，核对后即可使用。`),
      ],
    },
    {
      title: t`声线比对`,
      hint: t`两项都准备好后，可将音色与真人声线特征比对。`,
      items: comparison.length === 2 ? comparison : [],
    },
    {
      title: t`朗读辅助`,
      items: [
        ...item(
          "emotion/roberta-multilabel-28-3-classes",
          t`情绪分析`,
          t`识别台词情绪，帮助支持情绪控制的模型调整语气。`,
        ),
        ...item(
          "wetts/baker-bert",
          t`中文断句`,
          t`为标点较少的中文长句寻找停顿位置。`,
        ),
      ],
    },
  ].filter((group) => group.items.length);
  const items = groups.flatMap((group) => group.items);
  const viewed = useRef(new Set<string>());
  useEffect(() => {
    if (visible) recordAuxiliaryViews(items, viewed.current, firstRun);
  }, [visible, items, firstRun]);
  return {
    groups,
    ready: items.filter(({ entry }) => entry.resource === "Ready").length,
    total: items.length,
  };
}
