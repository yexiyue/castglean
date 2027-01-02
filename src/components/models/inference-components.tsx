import { Trans, useLingui } from "@lingui/react/macro";
import {
  DownloadIcon,
  PauseIcon,
  RefreshCwIcon,
  SquareIcon,
} from "@/components/icons";
import { TaskProgress } from "@/components/task-progress";
import { Button } from "@/components/ui/button";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type {
  Accelerator,
  ComponentOffer,
  ComponentProgress,
} from "@/lib/bindings";
import { formatBytes } from "@/lib/models";
import { CacheClear, componentNames as labels } from "./component-cache";
import { useComponentTask } from "./use-component-task";

function ComponentFailure({ reason }: { reason: string }) {
  switch (reason) {
    case "paused":
    case "cancelled":
      return null;
    case "driver":
      return <Trans>显卡驱动未就绪，请安装或更新驱动后重新检测。</Trans>;
    case "no_adapter":
      return <Trans>未检测到可用的 AMD 独显。请检查设备和驱动。</Trans>;
    case "unsupported_arch":
      return <Trans>此版本不支持当前显卡架构，可继续使用其他推理设备。</Trans>;
    case "runtime":
      return <Trans>运行库未能加载，请检查显卡驱动后重新检测。</Trans>;
    case "timeout":
      return <Trans>设备检测超时，请稍后重新检测。</Trans>;
    case "probe":
    case "unsupported":
      return <Trans>自检未通过，请检查显卡和驱动。原有设置已保留。</Trans>;
    case "download":
      return <Trans>下载中断，请检查网络后重试。</Trans>;
    case "integrity":
      return <Trans>文件校验失败，仅需重下损坏的文件。</Trans>;
    case "unpack":
    case "storage":
      return <Trans>无法写入或解压组件，请检查磁盘空间和目录权限。</Trans>;
    default:
      return <Trans>组件操作失败，请在合成结束后重试。</Trans>;
  }
}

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
        detail={
          progress?.bytes_per_second
            ? `${formatBytes(progress.bytes_per_second)}/s`
            : null
        }
        unit="bytes"
      />
    );
  }
  const labels = {
    verifying: t`正在校验文件…`,
    pausing: t`正在暂停…`,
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
  if (offer.state !== "missing" || offer.kind === "rocm" || !offer.worker_bytes)
    return <Trans>最多下载 {size}</Trans>;
  const program = formatBytes(offer.worker_bytes);
  const runtime = formatBytes(offer.bytes - offer.worker_bytes);
  return (
    <Trans>
      程序 {program}，系统运行库不可用时另需 {runtime}
    </Trans>
  );
}

function componentAction(
  { kind, state, bytes }: ComponentOffer,
  reason: string | null | undefined,
  cached: boolean,
  retry: boolean,
) {
  if (!bytes || state === "ready" || state === "unavailable") return null;
  const name = labels[kind];
  switch (reason) {
    case "unsupported_arch":
      return null;
    case "probe":
    case "runtime":
    case "driver":
    case "no_adapter":
    case "timeout":
      return { check: true, label: <Trans>重新检测 {name}</Trans> };
  }
  if (
    cached &&
    (!reason ||
      reason === "paused" ||
      reason === "cancelled" ||
      reason === "download")
  ) {
    return { check: false, label: <Trans>继续下载</Trans> };
  }
  if (retry || cached) return { check: false, label: <Trans>重试</Trans> };
  if (state === "update") return { check: false, label: <Trans>更新</Trans> };
  if (state === "repair") return { check: false, label: <Trans>修复</Trans> };
  return { check: false, label: <Trans>下载 {name}</Trans> };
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
  const {
    cache,
    progress,
    confirm,
    setConfirm,
    error,
    current,
    blocked: busy,
    change,
    stop,
    clear,
  } = useComponentTask(refresh, onChanging);
  const blocked = busy || disabled;
  return (
    <div className="divide-y border-t">
      {cache.issue && (
        <p role="alert" className="text-xs text-destructive">
          <Trans>无法操作下载缓存，请等待组件任务结束后重试。</Trans>
        </p>
      )}
      {offers.map((offer) => {
        const { kind, state } = offer;
        const installed = state !== "missing";
        const size = downloadSize(offer);
        const failure = error?.kind === kind ? error : null;
        const name = labels[kind];
        const saved = cache.entries.find((item) => item.kind === kind);
        const reason =
          failure?.reason ?? (state === "ready" ? null : saved?.status);
        const stopped = reason === "paused" || reason === "cancelled";
        const action = componentAction(
          offer,
          reason,
          !!saved,
          !!failure?.retry && !stopped,
        );
        const retained = formatBytes(saved?.bytes);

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
                    {!working && saved && (
                      <>
                        {" "}
                        · <Trans>已缓存 {retained}</Trans>
                      </>
                    )}
                    {!working && !saved && size && <> · {size}</>}
                    {offer.uncertain && state !== "ready" && (
                      <>
                        {" "}
                        ·{" "}
                        <Trans>无法确认是否为独显，下载后将进一步检测。</Trans>
                      </>
                    )}
                  </>
                )}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {working ? (
                progress?.cancellable && (
                  <>
                    {progress.phase.kind === "download" && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void stop(kind, true)}
                      >
                        <PauseIcon data-icon="inline-start" />
                        <Trans>暂停</Trans>
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => void stop(kind, false)}
                    >
                      <SquareIcon data-icon="inline-start" />
                      <Trans>取消</Trans>
                    </Button>
                  </>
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
                  {saved && stopped && (
                    <StatusIndicator tone="warning">
                      {reason === "paused" ? (
                        <Trans>已暂停</Trans>
                      ) : (
                        <Trans>已取消</Trans>
                      )}
                    </StatusIndicator>
                  )}
                  {saved && (
                    <CacheClear
                      kind={kind}
                      disabled={blocked}
                      onClear={() => clear(kind)}
                    />
                  )}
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
                  {action && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={blocked}
                      onClick={() => void change(kind, false)}
                    >
                      {action.check ? (
                        <RefreshCwIcon data-icon="inline-start" />
                      ) : (
                        <DownloadIcon data-icon="inline-start" />
                      )}
                      {action.label}
                    </Button>
                  )}
                </>
              )}
            </div>
            {working && <ComponentMeter progress={progress} />}
            {saved && action?.check && !working && !removing && (
              <p className="w-full text-xs text-muted-foreground">
                <Trans>重新检测会复用校验通过的文件，仅补齐缺失部分。</Trans>
              </p>
            )}
            {reason && !stopped && !working && !removing && (
              <p role="alert" className="w-full text-xs text-destructive">
                <ComponentFailure reason={reason} />
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}
