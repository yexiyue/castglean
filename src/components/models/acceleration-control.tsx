import { Trans, useLingui } from "@lingui/react/macro";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { refreshPreviewDevices } from "@/hooks/use-model-resources";
import {
  type Acceleration,
  type AccelerationAction,
  type CudaStatus,
  commands,
} from "@/lib/bindings";
import { synthesisDeviceLabel } from "@/lib/models";
import { InferenceComponents } from "./inference-components";

function NvidiaHint({ status }: { status: CudaStatus }) {
  switch (status.kind) {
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
      if (status.cudnn === "missing")
        return (
          <Trans>IndexTTS 暂用 CPU，可安装适用于 CUDA 13 的 cuDNN 9。</Trans>
        );
      if (status.cudnn === "failed")
        return <Trans>cuDNN 自检失败，IndexTTS 暂用 CPU。</Trans>;
  }
  return null;
}

export function AccelerationControl({ onRefresh }: { onRefresh?: () => void }) {
  const { t } = useLingui();
  const [state, setState] = useState<Acceleration>();
  const [busy, setBusy] = useState(true);
  const [changing, setChanging] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const check = useCallback(
    async (action: AccelerationAction) => {
      const id = ++request.current;
      setBusy(true);
      setFailed(false);
      try {
        const next = await commands.inferenceAcceleration(action);
        if (action.kind !== "read") refreshPreviewDevices();
        if (id !== request.current) return;
        setState(next);
        if (action.kind !== "read") onRefresh?.();
      } catch {
        if (id === request.current) setFailed(true);
      } finally {
        if (id === request.current) setBusy(false);
      }
    },
    [onRefresh],
  );
  useEffect(() => {
    void check({ kind: "read" });
    return () => {
      request.current++;
    };
  }, [check]);
  const devices = new Set(state?.available);
  if (state?.preference) devices.add(state.preference);
  const items = [
    { label: t`自动（推荐）`, value: "auto" as const },
    ...Array.from(devices, (value) => ({
      label: synthesisDeviceLabel(value),
      value,
    })),
  ];
  const selected = state && synthesisDeviceLabel(state.selected);
  const managed = state?.components != null;
  const download = (url: string, label: string) => (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => void openUrl(url).catch(() => setFailed(true))}
    >
      {label}
    </Button>
  );
  return (
    <section data-slot="inference-acceleration" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">
          <Trans>推理加速</Trans>
        </h3>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            items={items}
            value={state?.preference ?? "auto"}
            disabled={busy || changing || !state}
            onValueChange={(device) => {
              if (device)
                void check({
                  kind: "set",
                  device:
                    state?.available.find((item) => item === device) ?? null,
                });
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={t`推理加速`}
              className="min-w-36"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {items.map((item) => (
                  <SelectItem
                    key={item.value}
                    value={item.value}
                    disabled={
                      item.value !== "auto" &&
                      !state?.available.includes(item.value)
                    }
                  >
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy || changing}
            onClick={() => void check({ kind: "recheck" })}
          >
            <Trans>重新检测</Trans>
          </Button>
        </div>
      </div>
      <div
        aria-live="polite"
        className="space-y-1 text-xs leading-5 text-muted-foreground"
      >
        {busy ? (
          <Trans>正在检查推理设备…</Trans>
        ) : failed ? (
          <Trans>操作失败，请重新检测。</Trans>
        ) : (
          state && (
            <>
              <p>
                {state.preference && state.preference !== state.selected ? (
                  <Trans>所选设备不可用，暂用 CPU。重新检测后可恢复。</Trans>
                ) : (
                  <Trans>当前首选 {selected}。实际设备取决于模型支持。</Trans>
                )}
              </p>
              {!state.preference && (
                <p>
                  <Trans>
                    优先使用原生加速，其次使用 Vulkan。自检未通过时使用 CPU。
                  </Trans>
                </p>
              )}
              {state.selected === "Cpu" &&
                !state.preference &&
                (state.vulkan === "failed" || state.vulkan === "timeout") && (
                  <p>
                    <Trans>Vulkan 自检未通过，已回退到 CPU。</Trans>
                  </p>
                )}
              {!(managed && state.cuda.kind === "runtime_missing") &&
                !(
                  state.cuda.kind === "ready" &&
                  state.cuda.cudnn === "missing" &&
                  state.components?.some((o) => o.kind === "cudnn")
                ) &&
                state.cuda.kind !== "unsupported" &&
                !(
                  state.cuda.kind === "detection_failed" &&
                  (state.selected !== "Cpu" ||
                    state.components?.some((o) => o.kind === "rocm"))
                ) && (
                  <p>
                    <NvidiaHint status={state.cuda} />
                  </p>
                )}
              {state.rocm === "failed" && (
                <p>
                  <Trans>
                    ROCm 自检未通过。请核对驱动、运行库和独显架构，或继续使用
                    CPU。
                  </Trans>
                </p>
              )}
            </>
          )
        )}
      </div>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {!managed &&
          state?.cuda.kind === "runtime_missing" &&
          download(
            "https://developer.nvidia.com/cuda-13-0-2-download-archive",
            t`下载 CUDA Toolkit`,
          )}
        {state?.cuda.kind === "driver_too_old" &&
          download("https://www.nvidia.com/Download/index.aspx", t`更新驱动`)}
        {!managed &&
          state?.cuda.kind === "ready" &&
          state.cuda.cudnn === "missing" &&
          download(
            "https://developer.nvidia.com/cudnn-downloads",
            t`下载 cuDNN`,
          )}
      </div>
      {!!state?.components?.length && (
        <InferenceComponents
          offers={state.components}
          onChanging={setChanging}
          disabled={busy}
          refresh={async () => {
            await check({ kind: "read" });
            refreshPreviewDevices();
            onRefresh?.();
          }}
        />
      )}
    </section>
  );
}
