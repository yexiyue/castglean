import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CudaStatus, commands } from "@/lib/bindings";

import { refreshPreviewDevices } from "./use-model-resources";

const downloads = {
  cudnn: "https://developer.nvidia.com/cudnn-downloads",
  driver: "https://www.nvidia.com/Download/index.aspx",
  toolkit: "https://developer.nvidia.com/cuda-13-0-2-download-archive",
};

function missingDependency(
  status?: CudaStatus,
): keyof typeof downloads | undefined {
  if (status?.kind === "driver_too_old") return "driver";
  if (status?.kind === "runtime_missing") return "toolkit";
  if (status?.kind === "ready" && status.enabled && status.cudnn === "missing")
    return "cudnn";
}

export function useCudaRuntime(active = true) {
  const [status, setStatus] = useState<CudaStatus>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const previous = useRef<CudaStatus | undefined>(undefined);

  const refresh = useCallback(async (enabled?: boolean) => {
    const id = ++generation.current;
    setBusy(true);
    setFailed(false);
    try {
      const next: CudaStatus =
        enabled === undefined
          ? await commands.cudaRuntimeStatus()
          : await commands.cudaRuntimeEnable(enabled);
      if (id === generation.current) {
        const before = previous.current;
        previous.current = next;
        setStatus(next);
        if (
          enabled !== undefined ||
          before !== undefined ||
          (next.kind === "ready" && next.enabled)
        )
          refreshPreviewDevices();
      }
    } catch {
      if (id === generation.current) {
        setFailed(true);
        setStatus({ kind: "failed" });
      }
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!active || !isTauri()) return;
    void refresh();
    return () => {
      generation.current++;
    };
  }, [active, refresh]);

  const enabled = status?.kind === "ready" && status.enabled;
  const missing = missingDependency(status);

  return {
    status,
    busy,
    failed,
    visible: status != null && status.kind !== "unsupported",
    enabled,
    refresh,
    download: missing && {
      dependency: missing,
      open: () => void openUrl(downloads[missing]).catch(() => setFailed(true)),
    },
  };
}
