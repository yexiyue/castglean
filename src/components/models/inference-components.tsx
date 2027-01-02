import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type Accelerator,
  type ComponentOffer,
  type ComponentProgress,
  commands,
} from "@/lib/bindings";
import { formatBytes } from "@/lib/models";

const labels = { cuda: "CUDA", cudnn: "cuDNN", rocm: "ROCm" };

function componentPurpose(kind: Accelerator) {
  switch (kind) {
    case "cuda":
      return <Trans>NVIDIA 显卡加速</Trans>;
    case "cudnn":
      return <Trans>用于 IndexTTS 音色克隆</Trans>;
    case "rocm":
      return <Trans>AMD 独显加速</Trans>;
  }
}

function componentStatus(
  offer: ComponentOffer,
  progress: ComponentProgress | null | undefined,
  removing: boolean,
  hasDependent: boolean,
) {
  if (progress !== undefined) {
    if (progress && !progress.cancellable)
      return <Trans>正在刷新组件状态…</Trans>;
    const received = formatBytes(progress?.received ?? 0);
    return <Trans>正在准备组件，已下载 {received}</Trans>;
  }
  if (removing) {
    return hasDependent ? (
      <Trans>请先移除依赖 CUDA 的 cuDNN 组件。</Trans>
    ) : (
      <Trans>仅移除织声安装的组件，保留模型。</Trans>
    );
  }
  const purpose = componentPurpose(offer.kind);
  if (!offer.bytes) return purpose;
  const size = formatBytes(offer.bytes);
  return (
    <>
      {purpose} · <Trans>最多下载 {size}</Trans>
    </>
  );
}

export function InferenceComponents({
  offers,
  refresh,
  disabled,
}: {
  offers: ComponentOffer[];
  refresh: () => void;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const [progress, setProgress] = useState<ComponentProgress | null>(null);
  const [active, setActive] = useState<Accelerator | null>(null);
  const [confirm, setConfirm] = useState<Accelerator | null>(null);
  const [error, setError] = useState<string>();
  const current = active ?? progress?.kind;
  const blocked = disabled || !!current;
  const onFinished = useEffectEvent(refresh);
  useEffect(() => {
    let observed = false;
    let alive = true;
    let timer: number;
    const read = async () => {
      try {
        const next = await commands.componentProgress(false);
        if (!alive) return;
        if (!next && observed && !active) onFinished();
        observed = !!next;
        setProgress(next);
        if (next || active) timer = window.setTimeout(read, 600);
      } catch {
        if (alive && (observed || active))
          timer = window.setTimeout(read, 1500);
      }
    };
    void read();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [active]);
  const change = async (kind: Accelerator, remove: boolean) => {
    setActive(kind);
    setConfirm(null);
    setError(undefined);
    try {
      await commands.manageComponent(kind, remove);
      refresh();
    } catch (reason) {
      if (reason !== "cancelled")
        setError(
          reason === "probe" || reason === "unsupported"
            ? t`自检未通过，请检查显卡和驱动。原有设置已保留。`
            : reason === "download"
              ? t`下载或校验失败，请检查网络和磁盘空间后重试。`
              : t`组件操作失败，请在合成结束后重试。`,
        );
    } finally {
      setProgress(null);
      setActive(null);
    }
  };
  return (
    <div className="divide-y border-t">
      {offers.map((offer) => {
        const { kind, bytes, installed, update } = offer;
        const name = labels[kind];

        const working = current === kind;
        const removing = confirm === kind;
        const hasDependent =
          kind === "cuda" &&
          offers.some((o) => o.kind === "cudnn" && o.installed);
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
            data-slot={`component-${kind}`}
          >
            <div className="min-w-40 flex-1 space-y-1">
              <div className="text-sm font-medium">
                {name}{" "}
                {installed && (
                  <span className="text-xs font-normal text-muted-foreground">
                    {update ? <Trans>有更新</Trans> : <Trans>已安装</Trans>}
                  </span>
                )}
              </div>
              <p
                className="text-xs leading-5 text-muted-foreground"
                role="status"
              >
                {componentStatus(
                  offer,
                  working ? progress : undefined,
                  removing,
                  hasDependent,
                )}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {working ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={!progress?.cancellable}
                  onClick={() =>
                    void commands
                      .componentProgress(true)
                      .catch(() => setError(t`操作失败，请重新检测。`))
                  }
                >
                  <Trans>取消</Trans>
                </Button>
              ) : removing ? (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setConfirm(null)}
                  >
                    <Trans>取消</Trans>
                  </Button>
                  {!hasDependent && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={blocked}
                      onClick={() => void change(kind, true)}
                    >
                      <Trans>确认移除</Trans>
                    </Button>
                  )}
                </>
              ) : (
                <>
                  {installed && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={blocked}
                      onClick={() => setConfirm(kind)}
                    >
                      <Trans>移除</Trans>
                    </Button>
                  )}
                  {(bytes ?? 0) > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={blocked}
                      onClick={() => void change(kind, false)}
                    >
                      {update ? (
                        <Trans>更新</Trans>
                      ) : installed ? (
                        <Trans>修复</Trans>
                      ) : (
                        <Trans>安装 {name}</Trans>
                      )}
                    </Button>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
      {error && (
        <p role="alert" className="py-2 text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
