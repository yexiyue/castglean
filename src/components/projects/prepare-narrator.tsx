import type { ReactNode } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useModelResources } from "@/hooks/use-model-resources";
import {
  commands,
  type ChapterAudioDeviceChoice,
  type ModelPreparationPlan,
} from "@/lib/bindings";
import { formatBytes, variantOf } from "@/lib/models";
import { modelToPrepare } from "@/lib/narrator-choice";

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
  device,
  ready,
  hasVoice,
  blocked,
  onListen,
}: {
  /** 章节与设备的组合。传入 null 时停用，范围变化时丢弃上一范围的状态。 */
  scope: string | null;
  device: ChapterAudioDeviceChoice | null;
  ready: boolean;
  hasVoice: boolean;
  blocked: boolean;
  onListen: () => void;
}): ZoneParts | null {
  const { t } = useLingui();
  const { entries, refresh, loading, error: modelError } = useModelResources();
  const model = scope === null ? null : modelToPrepare(entries, device);
  const [plan, setPlan] = useState<ModelPreparationPlan | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preparation, setPreparation] = useState({ scope });
  if (preparation.scope !== scope) {
    setPreparation({ scope });
    setPlan(null);
    setWaiting(false);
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
  const state = model && variantOf(model.resource);
  useEffect(() => {
    if (scope === null || !waiting) return;
    if (
      modelError ||
      (state === "Ready" && blocked) ||
      state === "Failed" ||
      state === "Paused"
    ) {
      setWaiting(false);
      setError(true);
    }
    if (state === "Ready" && ready && hasVoice) {
      setWaiting(false);
      setPlan(null);
      onListen();
    }
  }, [scope, waiting, state, ready, hasVoice, blocked, modelError, onListen]);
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
  if (modelError)
    return {
      action: (
        <Button size="sm" onClick={() => void refresh()}>
          <Trans>重新读取音色</Trans>
        </Button>
      ),
    };
  if (!model) return null;
  async function prepare() {
    if (!model || busy) return;
    // 再次进入同一范围也会重新准备，上一轮的异步结果仍然失效。
    const current = () => activePreparation.current === preparation;
    setBusy(true);
    setError(false);
    try {
      if (!plan) {
        const next = await commands.modelPreparationPlan(
          model.backend,
          model.model,
        );
        if (current()) setPlan(next);
      } else {
        const result = await commands.prepareModel(
          model.backend,
          model.model,
          plan.fingerprint,
        );
        if (!current()) return;
        if (
          result === "Started" ||
          result === "AlreadyPreparing" ||
          result === "AlreadyReady"
        ) {
          setWaiting(true);
          await refresh();
        } else {
          setPlan(null);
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
      <Button
        size="sm"
        onClick={() => {
          setWaiting(false);
          setPlan(null);
        }}
      >
        <Trans>取消开听</Trans>
      </Button>
    ) : (
      <Button size="sm" disabled={busy} onClick={() => void prepare()}>
        {plan
          ? t`下载并开始听 · ${model.name} · ${formatBytes(plan.download_bytes)}`
          : t`准备旁白音色`}
      </Button>
    ),
  };
}
