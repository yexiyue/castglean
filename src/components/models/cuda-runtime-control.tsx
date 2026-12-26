import { Trans } from "@lingui/react/macro";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { useCudaRuntime } from "@/hooks/use-cuda-runtime";
import { formatBytes } from "@/lib/models";

export function CudaRuntimeControl() {
  const {
    status,
    supported,
    enabled,
    busy,
    percent,
    failed,
    setEnabled,
    openDriverDownload,
  } = useCudaRuntime();

  if (!supported || !status) return null;
  const total = "total" in status ? formatBytes(status.total) : null;
  const downloading = status.kind === "downloading";

  return (
    <>
      <Separator />
      <section
        data-slot="settings-cuda-runtime"
        className="flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-medium">
                <Trans comment="模型中心的可选 NVIDIA 章节生成加速设置">
                  NVIDIA CUDA 加速
                </Trans>
              </h3>
              {enabled ? (
                <Badge variant="secondary">
                  <Trans>已启用</Trans>
                </Badge>
              ) : downloading ? (
                <Badge variant="outline">
                  <Trans>准备中</Trans>
                </Badge>
              ) : null}
            </div>
            <p
              aria-live="polite"
              className="text-xs leading-5 text-muted-foreground"
            >
              {status.kind === "checking" ? (
                <Trans>正在检查 NVIDIA 显卡和运行库…</Trans>
              ) : status.kind === "driver_unavailable" ? (
                <Trans>需要受支持的 NVIDIA 显卡和兼容驱动。</Trans>
              ) : status.kind === "needs_download" ? (
                <Trans comment="total 是从 NVIDIA 下载的运行库压缩包总大小">
                  为 Kokoro 章节生成启用 CUDA，需先下载 {total}。
                </Trans>
              ) : downloading ? (
                <Trans>正在准备 CUDA 运行库…</Trans>
              ) : status.kind === "failed" || failed ? (
                <Trans>CUDA 准备失败，可重试或切回 CPU。</Trans>
              ) : enabled ? (
                <Trans>新的 Kokoro 章节生成任务将使用 CUDA。</Trans>
              ) : (
                <Trans>CUDA 运行库已就绪，章节生成当前使用 CPU。</Trans>
              )}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {status.kind === "driver_unavailable" && (
              <Button
                size="sm"
                variant="outline"
                onClick={openDriverDownload}
              >
                <Trans comment="打开 NVIDIA 官网的显卡驱动下载页">
                  下载驱动
                </Trans>
              </Button>
            )}
            {status.kind !== "checking" &&
              status.kind !== "driver_unavailable" &&
              !downloading && (
                <Button
                  size="sm"
                  variant={enabled ? "outline" : "default"}
                  disabled={busy}
                  onClick={() => void setEnabled(!enabled)}
                >
                  {enabled ? (
                    <Trans comment="停止用 CUDA 生成新章节，改用 CPU">
                      切换到 CPU
                    </Trans>
                  ) : (
                    <Trans comment="确认并启用 CUDA，可触发首次下载运行库">
                      启用 CUDA
                    </Trans>
                  )}
                </Button>
              )}
            {(status.kind === "driver_unavailable" ||
              status.kind === "failed") && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void setEnabled(false)}
              >
                <Trans comment="清除 CUDA 选择，让新的章节生成任务用 CPU">
                  使用 CPU
                </Trans>
              </Button>
            )}
          </div>
        </div>

        {downloading && (
          <div className="max-w-sm space-y-1.5 rounded-md border border-border/60 bg-muted/30 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
              <span>
                {formatBytes(status.received)} / {formatBytes(status.total)}
              </span>
              {percent != null && (
                <span className="font-medium text-foreground">
                  {percent.toFixed(1)}%
                </span>
              )}
            </div>
            <Progress value={percent ?? 0} className="h-1.5" />
          </div>
        )}
      </section>
    </>
  );
}
