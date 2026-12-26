import { isTauri } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useCallback, useEffect, useRef, useState } from "react";
import { type CudaStatus, commands } from "@/lib/bindings";

const NVIDIA_DRIVER_URL = "https://www.nvidia.com/Download/index.aspx";

/**
 * 宿主 CUDA 运行库状态与开关。仅在检查中或下载中按 1s 轮询，空闲时不空转 IPC。
 */
export function useCudaRuntime(active = true) {
  const [status, setStatus] = useState<CudaStatus>();
  const [working, setWorking] = useState(false);
  const [failed, setFailed] = useState(false);

  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const next = await commands.cudaRuntimeStatus();
      if (request !== generation.current) return;
      setStatus(next);
      setFailed(false);
    } catch {
      if (request === generation.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    if (!active || !isTauri()) return;
    void refresh();
    return () => {
      generation.current++;
    };
  }, [active, refresh]);

  const polling = status?.kind === "checking" || status?.kind === "downloading";
  useEffect(() => {
    if (!active || !polling || working) return;
    let disposed = false;
    let timer: number;
    async function poll() {
      await refresh();
      if (!disposed) timer = window.setTimeout(poll, 1000);
    }
    timer = window.setTimeout(poll, 1000);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [active, polling, working, refresh]);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      generation.current++;
      setWorking(true);
      setFailed(false);
      try {
        await commands.cudaRuntimeEnable(enabled);
        await refresh();
      } catch {
        setFailed(true);
      } finally {
        setWorking(false);
      }
    },
    [refresh],
  );

  const openDriverDownload = useCallback(() => {
    void openUrl(NVIDIA_DRIVER_URL).catch(() => setFailed(true));
  }, []);

  const supported = status != null && status.kind !== "unsupported";
  const enabled = status?.kind === "ready" && status.enabled;
  const percent =
    status?.kind === "downloading" && status.total > 0
      ? Math.min(100, Math.max(0, (status.received / status.total) * 100))
      : null;

  return {
    status,
    supported,
    enabled,
    percent,
    busy: working || polling,
    failed,
    setEnabled,
    openDriverDownload,
  };
}
