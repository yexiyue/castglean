import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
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
  missingBytes,
  resourceLabel,
  resourceProgress,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";

type ZoneParts = {
  status?: ReactNode;
  action?: ReactNode;
};

/**
 * 收听准备。播放栏左区只放只读状态、右区集中操作，所以同一份状态分别交出
 * `status` 与 `action`；两者必须成对渲染，不能各挂一个实例。
 */
export function usePrepareListening({
  multi,
  scope,
  projectId,
  chapterId,
  device,
  ready,
  hasVoice,
  blocked,
  onListen,
}: {
  multi?: {
    modelKey?: string;
    analyze?: () => void;
    analysisReady: boolean;
    analysisFailed: boolean;
    analyzing: boolean;
  };
  /** A change of chapter, device, mode or batch invalidates autoplay. */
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
  const { entries, refresh, loading: readingModels } = useModelResources();
  const {
    recommendation,
    pending: loading,
    failed,
    retry,
  } = useTtsRecommendation(scope !== null, projectId, chapterId, device);
  const [intent, setIntent] = useState<{
    scope: string;
    parallel?: boolean;
    modelKey?: string;
    model: RecommendedModel;
    phase: "confirm" | "starting" | "waiting" | "failed";
  } | null>(null);
  // A dismissed or superseded chapter must never start playing after a download.
  // Creating the first assistant session briefly hides the selected model.
  // Wait through that read. A different resolved binding cancels this intent.
  const modelKey = multi?.modelKey;
  if (
    intent &&
    (intent.scope !== scope ||
      (modelKey !== undefined && intent.modelKey !== modelKey))
  )
    setIntent(null);
  const consumed = useRef<typeof intent>(null);
  const hasCandidate = multi ? !!recommendation?.readyVoice : hasVoice;
  const analysisPending = intent?.parallel && !multi?.analysisReady;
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
    if (
      scope === null ||
      !waiting ||
      readingModels ||
      intent === consumed.current
    )
      return;
    const interrupted =
      cancelling ||
      state === "Paused" ||
      (intent.phase === "waiting" &&
        (state === "Missing" || state === "Partial"));
    const analysisStopped =
      analysisPending && !multi?.analyzing && multi?.analysisFailed;
    // A failed analysis or catalog read must not pin an outdated download
    // suggestion after the resource becomes ready. Let its own control recover.
    if (interrupted || analysisStopped || failed) {
      setIntent(null);
    } else if (state === "Failed") {
      setIntent({ ...intent, phase: "failed" });
    } else if (running && intent.phase === "starting") {
      setIntent({ ...intent, phase: "waiting" });
    } else if (state === "Ready" && !loading) {
      if (blocked || !recommendation?.readyVoice) {
        setIntent(null);
        return;
      }
      if (!ready || !hasCandidate || analysisPending) return;
      consumed.current = intent;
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
    hasCandidate,
    analysisPending,
    multi?.analysisFailed,
    multi?.analyzing,
    blocked,
    failed,
    loading,
    recommendation,
    onListen,
  ]);
  if (scope === null || (multi && modelKey === undefined && !intent))
    return null;
  if (!intent && hasCandidate) return null;
  if (!intent && multi && !failed && (!model || model.ready)) return null;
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
  const remaining = entry ? missingBytes(entry.resource) : model.missingBytes;
  const amount =
    entry && state !== "Missing"
      ? t(resourceLabel(entry.resource))
      : remaining == null
        ? t`需下载`
        : t`需下载 ${formatBytes(remaining)}`;
  const status = (entry ? state === "Ready" : model.ready)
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
          {analysisPending
            ? t`正在分析角色`
            : multi
              ? t`正在准备音色`
              : t`正在准备旁白`}{" "}
          · {model.name}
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
      <>
        {multi?.analyze && !intent.parallel && state !== "Ready" && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setIntent({ ...intent, parallel: true });
              captureAnalyticsEvent("listening_recovery_selected", {
                action: "parallel",
              });
              multi.analyze?.();
            }}
          >
            <Trans>同时分析本章</Trans>
          </Button>
        )}
        <Button
          variant="outline"
          size="sm"
          title={t`取消自动开听，下载会继续。`}
          aria-description={t`取消自动开听，下载会继续。`}
          onClick={() => {
            captureAnalyticsEvent("listening_recovery_selected", {
              action: "cancel",
            });
            setIntent(null);
          }}
        >
          <Trans>取消开听</Trans>
        </Button>
      </>
    ) : cancelling ? null : running && !confirm ? (
      <Button
        size="sm"
        onClick={() => setIntent({ scope, model, modelKey, phase: "waiting" })}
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
              : multi
                ? t`准备音色 · ${model.name}`
                : t`准备旁白 · ${model.name}`
          }
          onClick={() =>
            setIntent({ scope, model, modelKey, phase: "confirm" })
          }
        >
          <span className="truncate">
            {state === "Paused" ? (
              <Trans>继续准备</Trans>
            ) : multi ? (
              <Trans>准备音色</Trans>
            ) : (
              <Trans>准备旁白</Trans>
            )}
          </span>
        </Button>
        {confirm && (
          <ModelPreparationDialog
            model={model}
            listen={multi ? "multi_role" : "narrator"}
            onClose={() => setIntent(null)}
            onStarted={() => {
              captureAnalyticsEvent("listening_recovery_selected", {
                action: "prepare",
              });
              setIntent({ scope, model, modelKey, phase: "starting" });
              void refresh();
            }}
          />
        )}
      </>
    ),
  };
}
