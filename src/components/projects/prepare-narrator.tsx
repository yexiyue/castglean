import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useModelResources } from "@/hooks/use-model-resources";
import { commands, type ChapterAudioDeviceChoice, type ModelPreparationPlan } from "@/lib/bindings";
import { formatBytes, variantOf } from "@/lib/models";
import { narratorModel } from "@/lib/narrator-choice";

export function PrepareNarrator({
  device,
  ready,
  hasVoice,
  blocked,
  onListen,
}: {
  device: ChapterAudioDeviceChoice | null;
  ready: boolean;
  hasVoice: boolean;
  blocked: boolean;
  onListen: () => void;
}) {
  const { t } = useLingui();
  const { entries, refresh, loading, error: modelError } = useModelResources();
  const model = narratorModel(entries, false, device);
  const [plan, setPlan] = useState<ModelPreparationPlan | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const state = model && variantOf(model.resource);
  useEffect(() => {
    if (!waiting) return;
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
  }, [waiting, state, ready, hasVoice, blocked, modelError, onListen]);
  if (hasVoice && !waiting && !error) return null;
  if (!model && loading)
    return (
      <span role="status">
        <Trans>正在查找可用旁白…</Trans>
      </span>
    );
  if (modelError)
    return (
      <Button size="xs" onClick={() => void refresh()}>
        <Trans>重新读取音色</Trans>
      </Button>
    );
  if (!model) return null;
  async function prepare() {
    if (!model || busy) return;
    setBusy(true);
    setError(false);
    try {
      if (!plan) {
        const next = await commands.modelPreparationPlan(
          model.backend,
          model.model,
        );
        if (live.current) setPlan(next);
      } else {
        const result = await commands.prepareModel(
          model.backend,
          model.model,
          plan.fingerprint,
        );
        if (!live.current) return;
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
      if (live.current) setError(true);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <div className="flex items-center gap-2 text-xs">
      {waiting ? (
        <>
          <span role="status">
            <Trans>正在准备旁白</Trans>
          </span>
          <Button
            size="xs"
            onClick={() => {
              setWaiting(false);
              setPlan(null);
            }}
          >
            <Trans>取消开听</Trans>
          </Button>
        </>
      ) : (
        <Button size="xs" disabled={busy} onClick={() => void prepare()}>
          {plan
            ? t`下载并开始听 · ${model.name} · ${formatBytes(plan.download_bytes)}`
            : t`准备旁白音色`}
        </Button>
      )}
      {error && (
        <span role="alert">
          <Trans>准备失败，请重试。</Trans>
        </span>
      )}
    </div>
  );
}
