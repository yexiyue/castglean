import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import {
  commands,
  type OfficialPackageProgress,
  type OfficialVoice,
  type VoiceFileSelection,
} from "@/lib/bindings";
import {
  assertCurrent,
  type ModelPreparationProgress,
  type Preparation,
  prepareModels,
} from "@/lib/casting-preparation";
import { retrieveOfficialPackages } from "@/lib/official-download";

export type CastingPreparation = {
  plan: Preparation;
  projectId: string;
  refresh: () => Promise<void>;
};

export type SourceProgress =
  | { stage: "models"; model?: ModelPreparationProgress }
  | { stage: "connecting" }
  | OfficialPackageProgress;

export function useVoicePackageSource(
  official: OfficialVoice[],
  preparation: CastingPreparation | undefined,
  onPrepared: () => void,
) {
  const { t } = useLingui();
  const [progress, setProgress] = useState<SourceProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function choose(): Promise<VoiceFileSelection | null> {
    setError(null);
    if (!preparation && !official.length) return commands.selectVoicePackages();
    const control = new AbortController();
    controller.current = control;
    const { signal } = control;
    let phase: "models" | "packages" | "bindings" = "models";
    try {
      if (preparation) {
        setProgress({ stage: "models" });
        try {
          await prepareModels(
            commands,
            preparation.projectId,
            preparation.plan,
            signal,
            (model) => setProgress({ stage: "models", model }),
          );
        } finally {
          void preparation.refresh();
        }
        signal.throwIfAborted();
        if (!official.length) {
          onPrepared();
          return null;
        }
      }
      phase = "packages";
      setProgress({ stage: "connecting" });
      const files = await retrieveOfficialPackages(
        official.map((voice) => voice.id),
        signal,
        setProgress,
        () => setError(t`未能停止下载，下载结束后不会继续导入。`),
      );
      if (!files) return null;
      if (preparation) {
        phase = "bindings";
        setProgress({ stage: "models" });
        try {
          await assertCurrent(commands, preparation.projectId, preparation.plan);
          signal.throwIfAborted();
        } catch (cause) {
          await commands.releaseVoiceSelection(files.id);
          void preparation.refresh();
          throw cause;
        }
      }
      return files;
    } catch (cause) {
      if (signal.aborted || cause === "official_cancelled") return null;
      const code = cause instanceof Error ? cause.message : cause;
      if (phase === "bindings" || code === "changed") {
        setError(t`绑定或资源已变化，请关闭后重新核对。`);
      } else if (phase === "models") {
        setError(code === "space"
          ? t`可用空间不足，请清理后重试。`
          : t`模型准备未完成，请检查模型中心后重试。`);
      } else {
        setError(code === "official_invalid"
          ? t`音色包校验失败，请重新下载。`
          : t`下载未完成，请检查网络和可用空间后重试。`);
      }
      return null;
    } finally {
      controller.current = null;
      setProgress(null);
      setCancelling(false);
    }
  }
  return {
    choose, progress, error, cancelling,
    clearError: () => setError(null),
    cancel() {
      setCancelling(true);
      controller.current?.abort();
    },
  };
}
