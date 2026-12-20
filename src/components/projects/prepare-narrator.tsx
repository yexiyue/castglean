import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useState } from "react";
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
import { ResourceStatus } from "@/components/models/model-resource-feedback";
import { ModelRecommendationBlockers } from "@/components/models/speech-recommendation";
import { Button } from "@/components/ui/button";
import { useModelResources } from "@/hooks/use-model-resources";
import { useTtsRecommendation } from "@/hooks/use-tts-recommendation";
import type {
  ChapterAudioDeviceChoice,
  RecommendedModel_Serialize as RecommendedModel,
} from "@/lib/bindings";
import {
  formatBytes,
  resourceProgress,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";

type ZoneParts = {
  status?: ReactNode;
  action?: ReactNode;
};

/**
 * 旁白准备。播放栏左区只放只读状态、右区集中操作，所以同一份状态分别交出
 * `status` 与 `action`；两者必须成对渲染，不能各挂一个实例。
 */
export function usePrepareNarrator({
  scope,
  projectId,
  chapterId,
  device,
  ready,
  hasVoice,
  blocked,
  onListen,
}: {
  /** 章节与设备的组合。传入 null 时停用，范围变化时丢弃上一范围的状态。 */
  scope: string | null;
  projectId: string;
  chapterId: string;
  device: ChapterAudioDeviceChoice | null;
  ready: boolean;
  hasVoice: boolean;
  blocked: boolean;
  onListen: () => void;
}): ZoneParts | null {
  const { t } = useLingui();
  const {
    entries,
    refresh,
    loading: readingModels,
    error: modelError,
  } = useModelResources();
  const {
    recommendation,
    pending: loading,
    failed,
    retry,
  } = useTtsRecommendation(scope !== null, projectId, chapterId, device);
  const [intent, setIntent] = useState<{
    scope: string;
    model: RecommendedModel;
    phase: "confirm" | "starting" | "waiting" | "failed";
  } | null>(null);
  // A dismissed or superseded chapter must never start playing after a download.
  if (intent && intent.scope !== scope) setIntent(null);
  const model = intent?.model ?? recommendation?.primary;
  const waiting = intent?.phase === "starting" || intent?.phase === "waiting";
  const error = intent?.phase === "failed";
  const entry = entries.find(
    (candidate) =>
      candidate.backend === model?.backend && candidate.model === model.model,
  );
  const state = entry && variantOf(entry.resource);
  const progress = entry && resourceProgress(entry.resource);
  const cancelling =
    typeof entry?.resource === "object" &&
    entry.resource.Preparing?.phase === "Cancelling";
  const running = !!progress && !progress.paused && !cancelling;
  useEffect(() => {
    if (scope === null || !waiting || readingModels) return;
    if (
      cancelling ||
      state === "Paused" ||
      (intent.phase === "waiting" &&
        (state === "Missing" || state === "Partial"))
    ) {
      // An interrupted or cancelled download no longer authorizes autoplay.
      setIntent(null);
    } else if (running && intent.phase === "starting") {
      setIntent({ ...intent, phase: "waiting" });
    } else if (
      modelError ||
      failed ||
      (state === "Ready" &&
        !loading &&
        (blocked || !recommendation?.readyVoice)) ||
      state === "Failed"
    ) {
      setIntent((current) => current && { ...current, phase: "failed" });
    } else if (state === "Ready" && ready && hasVoice) {
      setIntent(null);
      onListen();
    }
  }, [
    scope,
    waiting,
    intent,
    readingModels,
    running,
    cancelling,
    state,
    ready,
    hasVoice,
    blocked,
    modelError,
    failed,
    loading,
    recommendation,
    onListen,
  ]);
  if (scope === null) return null;
  if (hasVoice && !waiting && !error) return null;
  if (!model && loading)
    return {
      status: (
        <span role="status" className="min-w-0 truncate">
          <Trans>正在查找可用旁白…</Trans>
        </span>
      ),
    };
  if (failed && !intent)
    return {
      action: (
        <Button size="sm" onClick={retry}>
          <Trans>重新读取音色</Trans>
        </Button>
      ),
    };
  if (!model)
    return {
      status: (
        <p className="min-w-0 truncate">
          {recommendation?.blockers.length ? (
            <ModelRecommendationBlockers blockers={recommendation.blockers} />
          ) : (
            <Trans>当前语言和设备暂无已验证的模型推荐</Trans>
          )}
        </p>
      ),
      action: (
        <Link to="/models" className="text-xs underline">
          <Trans>查看模型中心</Trans>
        </Link>
      ),
    };
  const deviceName = synthesisDeviceLabel(model.device);
  const amount =
    model.missingBytes == null
      ? t`需下载`
      : t`需下载 ${formatBytes(model.missingBytes)}`;
  const status = model.ready
    ? `${model.name} · ${deviceName}`
    : `${amount} · ${model.name} · ${deviceName}`;
  const confirm = intent?.phase === "confirm";

  return {
    status:
      entry && !error && (progress || state === "Paused") ? (
        <>
          <ResourceStatus
            layout="compact"
            resource={entry.resource}
            name={model.name}
          />
          <span className="min-w-0 truncate" title={model.name}>
            {model.name}
          </span>
        </>
      ) : waiting ? (
        <span role="status" className="min-w-0 truncate">
          <Trans>正在准备旁白</Trans> · {model.name}
        </span>
      ) : error ? (
        <span role="alert" className="min-w-0 truncate">
          <Trans>准备失败，请重试。</Trans>
        </span>
      ) : (
        <span className="min-w-0 truncate" title={status}>
          {status}
        </span>
      ),
    action: waiting ? (
      <Button
        variant="outline"
        size="sm"
        title={t`取消自动开听，下载会继续。`}
        aria-description={t`取消自动开听，下载会继续。`}
        onClick={() => setIntent(null)}
      >
        <Trans>取消开听</Trans>
      </Button>
    ) : cancelling ? null : running && !confirm ? (
      <Button
        size="sm"
        onClick={() => setIntent({ scope, model, phase: "waiting" })}
      >
        <Trans>就绪后开听</Trans>
      </Button>
    ) : (
      <>
        <Button
          size="sm"
          className="min-w-0"
          aria-haspopup="dialog"
          aria-label={
            state === "Paused"
              ? t`继续准备 · ${model.name}`
              : t`准备旁白 · ${model.name}`
          }
          onClick={() => setIntent({ scope, model, phase: "confirm" })}
        >
          <span className="truncate">
            {state === "Paused" ? (
              <Trans>继续准备</Trans>
            ) : (
              <Trans>准备旁白</Trans>
            )}
          </span>
        </Button>
        {confirm && (
          <ModelPreparationDialog
            model={model}
            listen
            onClose={() => setIntent(null)}
            onStarted={() => {
              setIntent({ scope, model, phase: "starting" });
              void refresh();
            }}
          />
        )}
      </>
    ),
  };
}
