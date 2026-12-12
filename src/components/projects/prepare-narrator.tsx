import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ModelRecommendationBlockers } from "@/components/models/speech-recommendation";
import { Button } from "@/components/ui/button";
import { useModelResources } from "@/hooks/use-model-resources";
import { useTtsRecommendation } from "@/hooks/use-tts-recommendation";
import {
  type ChapterAudioDeviceChoice,
  commands,
  type ModelPreparationPlan,
  type RecommendedModel_Serialize as RecommendedModel,
} from "@/lib/bindings";
import { formatBytes, synthesisDeviceLabel, variantOf } from "@/lib/models";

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
  const { entries, refresh, error: modelError } = useModelResources();
  const {
    recommendation,
    pending: loading,
    failed,
    retry,
  } = useTtsRecommendation(scope !== null, projectId, chapterId, device);
  // A confirmation belongs to the model that supplied its fingerprint.
  const [download, setDownload] = useState<{
    model: RecommendedModel;
    plan: ModelPreparationPlan;
    waiting: boolean;
  } | null>(null);
  const model = download?.model ?? recommendation?.primary;
  const waiting = download?.waiting ?? false;
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preparation, setPreparation] = useState({ scope });
  if (preparation.scope !== scope) {
    setPreparation({ scope });
    setDownload(null);
    setError(false);
    setBusy(false);
  }
  const activePreparation = useRef<typeof preparation | null>(null);
  useLayoutEffect(() => {
    activePreparation.current = preparation;
    return () => {
      activePreparation.current = null;
    };
  }, [preparation]);
  const entry = entries.find(
    (candidate) =>
      candidate.backend === model?.backend && candidate.model === model.model,
  );
  const state = entry && variantOf(entry.resource);
  useEffect(() => {
    if (scope === null || !waiting) return;
    if (
      modelError ||
      failed ||
      (state === "Ready" &&
        !loading &&
        (blocked || !recommendation?.readyVoice)) ||
      state === "Failed" ||
      state === "Paused"
    ) {
      setDownload(null);
      setError(true);
    } else if (state === "Ready" && ready && hasVoice) {
      setDownload(null);
      onListen();
    }
  }, [
    scope,
    waiting,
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
  if (failed && !download)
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
  async function prepare() {
    if (!model || busy) return;
    // 再次进入同一范围也会重新准备，上一轮的异步结果仍然失效。
    const current = () => activePreparation.current === preparation;
    setBusy(true);
    setError(false);
    try {
      if (!download) {
        const plan = await commands.modelPreparationPlan(
          model.backend,
          model.model,
        );
        if (current()) setDownload({ model, plan, waiting: false });
      } else {
        const result = await commands.prepareModel(
          model.backend,
          model.model,
          download.plan.fingerprint,
        );
        if (!current()) return;
        if (
          result === "Started" ||
          result === "AlreadyPreparing" ||
          result === "AlreadyReady"
        ) {
          setDownload({ ...download, waiting: true });
          await refresh();
        } else {
          setDownload(null);
          setError(true);
        }
      }
    } catch {
      if (current()) setError(true);
    } finally {
      if (current()) setBusy(false);
    }
  }
  return {
    status: (
      <>
        {!waiting && !error && (
          <span className="min-w-0 truncate">
            <Trans>已验证可在此设备上合成</Trans> ·{" "}
            {synthesisDeviceLabel(model.device)}
          </span>
        )}
        {waiting && (
          <span role="status" className="min-w-0 truncate">
            <Trans>正在准备旁白</Trans>
          </span>
        )}
        {error && (
          <span role="alert" className="min-w-0 truncate">
            <Trans>准备失败，请重试。</Trans>
          </span>
        )}
      </>
    ),
    action: waiting ? (
      <Button size="sm" onClick={() => setDownload(null)}>
        <Trans>取消开听</Trans>
      </Button>
    ) : (
      <Button size="sm" disabled={busy} onClick={() => void prepare()}>
        {download
          ? t`下载并开始听 · ${model.name} · ${formatBytes(download.plan.download_bytes)}`
          : t`准备旁白 · ${model.name}`}
      </Button>
    ),
  };
}
