import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useState } from "react";
import { DownloadIcon, SquareIcon } from "@/components/icons";
import { TaskProgress } from "@/components/task-progress";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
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

function ComponentMeter({ progress }: { progress: ComponentProgress | null }) {
  const { t } = useLingui();
  const phase = progress?.phase;
  if (phase?.kind === "download") {
    const { part, received, total } = phase;
    const label =
      part.kind === "program"
        ? t`下载推理程序`
        : part.kind === "device"
          ? t`下载设备数据`
          : t`下载运行库（${part.index}/${part.count}）`;
    return (
      <TaskProgress
        label={label}
        current={received}
        total={total}
        unit="bytes"
      />
    );
  }
  const labels = {
    preparing: t`正在准备…`,
    checking: t`正在检测运行环境…`,
    unpacking: t`正在解压…`,
    applying: t`正在安装…`,
    removing: t`正在移除…`,
    cancelling: t`正在取消…`,
  };
  return <TaskProgress label={labels[phase?.kind ?? "preparing"]} />;
}

function downloadSize(offer: ComponentOffer) {
  if (!offer.bytes || offer.state === "ready" || offer.state === "unavailable")
    return null;
  const size = formatBytes(offer.bytes);
  if (offer.kind === "rocm" || !offer.worker_bytes)
    return <Trans>最多下载 {size}</Trans>;
  const program = formatBytes(offer.worker_bytes);
  const runtime = formatBytes(offer.bytes - offer.worker_bytes);
  return (
    <Trans>
      程序 {program}，系统运行库不可用时另需 {runtime}
    </Trans>
  );
}

export function InferenceComponents({
  offers,
  onChanging,
  refresh,
  disabled,
}: {
  offers: ComponentOffer[];
  onChanging: (changing: boolean) => void;
  refresh: () => Promise<void>;
  disabled: boolean;
}) {
  const { t } = useLingui();
  const [progress, setProgress] = useState<ComponentProgress | null>(null);
  const [active, setActive] = useState<Accelerator | null>(null);
  const [confirm, setConfirm] = useState<Accelerator | null>(null);
  const [error, setError] = useState<{
    kind: Accelerator;
    message: string;
    retry?: boolean;
  }>();
  const current = active ?? progress?.kind;
  const blocked = disabled || !!current;
  const changing = !!current;
  useEffect(() => {
    onChanging(changing);
    return () => onChanging(false);
  }, [changing, onChanging]);
  const onFinished = useEffectEvent(refresh);
  useEffect(() => {
    let observed = false;
    let alive = true;
    let timer: number;
    const read = async () => {
      try {
        const next = await commands.componentProgress(false);
        if (!alive) return;
        if (!next && observed && !active) await onFinished();
        if (!alive) return;
        observed = !!next;
        if (next || !active) setProgress(next);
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
    if (remove)
      setProgress({ kind, phase: { kind: "removing" }, cancellable: false });
    setConfirm(null);
    setError(undefined);
    try {
      await commands.manageComponent(kind, remove);
      await refresh();
    } catch (reason) {
      if (reason !== "cancelled")
        setError({
          kind,
          retry: !remove,
          message:
            reason === "probe" || reason === "unsupported"
              ? t`自检未通过，请检查显卡和驱动。原有设置已保留。`
              : reason === "download"
                ? t`下载或校验失败，请检查网络和磁盘空间后重试。`
                : t`组件操作失败，请在合成结束后重试。`,
        });
    } finally {
      setProgress(null);
      setActive(null);
    }
  };
  return (
    <div className="divide-y border-t">
      {offers.map((offer) => {
        const { kind, bytes, state } = offer;
        const installed = state !== "missing";
        const size = downloadSize(offer);
        const failure = error?.kind === kind ? error : null;
        const name = labels[kind];

        const working = current === kind;
        const removing = confirm === kind;
        const hasDependent =
          kind === "cuda" &&
          offers.some((o) => o.kind === "cudnn" && o.state !== "missing");
        return (
          <div
            key={kind}
            className="flex flex-wrap items-center justify-between gap-2 py-2"
            data-slot={`component-${kind}`}
          >
            <div className="min-w-40 flex-1 space-y-1">
              <div className="text-sm font-medium">{name}</div>
              <p className="text-xs leading-5 text-muted-foreground">
                {removing ? (
                  hasDependent ? (
                    <Trans>请先移除依赖 CUDA 的 cuDNN 组件。</Trans>
                  ) : (
                    <Trans>仅移除织声安装的组件，保留模型。</Trans>
                  )
                ) : (
                  <>
                    {componentPurpose(kind)}
                    {!working && offer.system && (
                      <>
                        {" "}
                        · <Trans>使用系统运行库</Trans>
                      </>
                    )}
                    {!working && size && <> · {size}</>}
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {working ? (
                progress?.cancellable && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      void commands
                        .componentProgress(true)
                        .then(setProgress)
                        .catch(() =>
                          setError({
                            kind,
                            message: t`操作失败，请重新检测。`,
                          }),
                        )
                    }
                  >
                    <SquareIcon data-icon="inline-start" />
                    <Trans>取消</Trans>
                  </Button>
                )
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
                  {state === "ready" && (
                    <StatusIndicator tone="success">
                      <Trans>已就绪</Trans>
                    </StatusIndicator>
                  )}
                  {state === "unavailable" && (
                    <StatusIndicator tone="warning">
                      <Trans>暂不可用</Trans>
                    </StatusIndicator>
                  )}
                  {state === "repair" && (
                    <StatusIndicator tone="warning">
                      <Trans>未通过检查</Trans>
                    </StatusIndicator>
                  )}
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
                  {(bytes ?? 0) > 0 &&
                    state !== "ready" &&
                    state !== "unavailable" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={blocked}
                        onClick={() => void change(kind, false)}
                      >
                        <DownloadIcon data-icon="inline-start" />
                        {failure?.retry ? (
                          <Trans>重试</Trans>
                        ) : state === "update" ? (
                          <Trans>更新</Trans>
                        ) : installed ? (
                          <Trans>修复</Trans>
                        ) : (
                          <Trans>下载 {name}</Trans>
                        )}
                      </Button>
                    )}
                </>
              )}
            </div>
            {working && <ComponentMeter progress={progress} />}
            {failure && (
              <p role="alert" className="w-full text-xs text-destructive">
                {failure.message}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
