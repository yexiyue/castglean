import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { useCudaRuntime } from "@/hooks/use-cuda-runtime";

type Props = { cuda: ReturnType<typeof useCudaRuntime> };

export function CudaDetail({ cuda }: Props) {
  if (cuda.busy) return <Trans>正在检查 NVIDIA 显卡和运行库…</Trans>;
  if (cuda.failed) return <Trans>操作失败，请重新检测。</Trans>;
  switch (cuda.status?.kind) {
    case "detection_failed":
      return <Trans>未能检测到 NVIDIA 显卡，可继续使用 CPU。</Trans>;
    case "unsupported_gpu":
      return <Trans>当前版本不支持这张显卡的计算能力，可继续使用 CPU。</Trans>;
    case "driver_too_old":
      return <Trans>请将 NVIDIA 驱动更新至 580 或更高版本。</Trans>;
    case "runtime_missing":
      return (
        <Trans>缺少 CUDA 13.0 运行库。请从 NVIDIA 官网安装后重新检测。</Trans>
      );
    case "failed":
      return <Trans>CUDA 自检失败，可继续使用 CPU。</Trans>;
    case "ready":
      if (cuda.enabled && cuda.status.cudnn === "missing") {
        return (
          <Trans>
            CUDA 已启用。IndexTTS 暂用 CPU，安装适用于 CUDA 13 的 cuDNN 9
            后可重新检测。
          </Trans>
        );
      }
      if (cuda.enabled && cuda.status.cudnn === "failed") {
        return <Trans>CUDA 已启用。cuDNN 自检失败，IndexTTS 暂用 CPU。</Trans>;
      }
      return cuda.enabled ? (
        <Trans>新章节将为支持的语音模型使用 CUDA。</Trans>
      ) : (
        <Trans>CUDA 已就绪，新章节当前使用 CPU。</Trans>
      );
    default:
      return null;
  }
}

export function CudaActions({
  cuda,
  recheck = true,
}: Props & { recheck?: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {cuda.download && (
        <Button
          size="sm"
          variant="outline"
          disabled={cuda.busy}
          onClick={cuda.download.open}
        >
          {cuda.download.dependency === "driver" && <Trans>更新驱动</Trans>}
          {cuda.download.dependency === "cudnn" && <Trans>下载 cuDNN</Trans>}
          {cuda.download.dependency === "toolkit" && (
            <Trans>下载 CUDA Toolkit</Trans>
          )}
        </Button>
      )}
      {cuda.status?.kind === "ready" ? (
        <Button
          size="sm"
          variant={cuda.enabled ? "outline" : "default"}
          disabled={cuda.busy}
          onClick={() => void cuda.refresh(!cuda.enabled)}
        >
          {cuda.enabled ? <Trans>切换到 CPU</Trans> : <Trans>启用 CUDA</Trans>}
        </Button>
      ) : null}
      {recheck &&
      (cuda.status?.kind !== "ready" ||
        (cuda.enabled && cuda.status.cudnn !== "ready")) ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={cuda.busy}
          onClick={() => void cuda.refresh()}
        >
          <Trans>重新检测</Trans>
        </Button>
      ) : null}
    </div>
  );
}

export function CudaRuntimeControl() {
  const cuda = useCudaRuntime();
  if (!cuda.visible) return null;
  return (
    <>
      <Separator />
      <section
        data-slot="settings-cuda-runtime"
        className="flex flex-wrap items-center justify-between gap-3"
      >
        <div className="min-w-48 flex-1 space-y-1">
          <h3 className="text-sm font-medium">
            <Trans>NVIDIA CUDA 加速</Trans>
          </h3>
          <p
            aria-live="polite"
            className="text-xs leading-5 text-muted-foreground"
          >
            <CudaDetail cuda={cuda} />
          </p>
        </div>
        <CudaActions cuda={cuda} />
      </section>
    </>
  );
}
