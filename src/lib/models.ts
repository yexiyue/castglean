import { msg } from "@lingui/core/macro";
import prettyBytes from "pretty-bytes";

import type {
  InferenceDevice,
  ModelEntry,
  PrepareOutcome,
  ResourceState,
} from "@/lib/bindings";

export type { ModelEntry, PrepareOutcome, ResourceState };

/** 文本分析使用同一资源订阅，但不参与语音模型选择。 */
export function modelCategory(entry: ModelEntry): "analysis" | "speech" {
  return entry.backend === "emotion" ? "analysis" : "speech";
}

/** 模型条目的稳定标识：`backend/model`。 */
export function modelId(entry: Pick<ModelEntry, "backend" | "model">): string {
  return `${entry.backend}/${entry.model}`;
}

/** Kokoro 的旧标题早于 Metal 和 CUDA 支持，实际设备由宿主单独提供。 */
export function displayModel<
  T extends Pick<ModelEntry, "backend" | "name"> | null,
>(entry: T): T {
  if (entry?.backend !== "kokoro") return entry;
  return { ...entry, name: entry.name.replace(/ \(Candle\/ORT CPU\)$/, "") };
}

/** 合成设备的展示名：Metal 与 CUDA 用官方写法，CPU 保持大写。 */
export function synthesisDeviceLabel(device: InferenceDevice | string): string {
  if (device === "Cpu") return "CPU";
  if (device === "Cuda") return "CUDA";
  if (device === "Metal") return "Metal";
  return device;
}

export function findModel(
  entries: readonly ModelEntry[],
  id: string | undefined | null,
): ModelEntry | undefined {
  if (!id) return undefined;
  return entries.find((entry) => modelId(entry) === id);
}

type ResourceVariant =
  | "Ready"
  | "Missing"
  | "Partial"
  | "Paused"
  | "Preparing"
  | "Downloading"
  | "Failed";

/** externally-tagged enum 的变体判别（unit 变体是裸字符串）。 */
export function variantOf(state: ResourceState): ResourceVariant {
  if (typeof state === "string") return state;
  if ("Missing" in state) return "Missing";
  if ("Partial" in state) return "Partial";
  if ("Interrupted" in state) return "Paused";
  if ("Preparing" in state) return "Preparing";
  if ("Downloading" in state) return "Downloading";
  if ("Paused" in state) return "Paused";
  return "Failed";
}

/** 是否处于有字节进度的传输态（下载中/已暂停）；准备转换阶段无百分比，不在此列。 */
export function transferActive(state: ResourceState): boolean {
  const variant = variantOf(state);
  return variant === "Downloading" || variant === "Paused";
}

/** 字节量的紧凑显示（pretty-bytes）；无效值显示占位符，零字节如实显示。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  return prettyBytes(bytes);
}

/** 该条目准备资源还需下载的字节量。 */
export function missingBytes(state: ResourceState): number {
  if (typeof state !== "string" && state.Missing) {
    return state.Missing.missing_bytes ?? 0;
  }
  if (typeof state !== "string" && state.Partial) {
    return state.Partial.missing_bytes ?? 0;
  }
  if (typeof state !== "string" && state.Failed) {
    return state.Failed.missing_bytes ?? 0;
  }
  if (typeof state !== "string" && state.Downloading) {
    return Math.max(
      0,
      (state.Downloading.total_bytes ?? 0) -
        (state.Downloading.downloaded_bytes ?? 0),
    );
  }
  if (typeof state !== "string" && state.Paused) {
    return Math.max(
      0,
      (state.Paused.total_bytes ?? 0) - (state.Paused.downloaded_bytes ?? 0),
    );
  }
  return 0;
}

/** 下载进度与宿主估算的速率/剩余时间；不在前端重复采样。 */
export function downloadProgress(state: ResourceState): {
  downloaded: number;
  total: number;
  currentFile: string | null;
  bytesPerSecond: number | null;
  remainingSeconds: number | null;
  stalled: boolean;
} | null {
  if (typeof state === "string") return null;
  const payload = state.Downloading ?? state.Paused;
  if (!payload) return null;
  return {
    downloaded: payload.downloaded_bytes ?? 0,
    total: payload.total_bytes ?? 0,
    currentFile: payload.current_file ?? null,
    bytesPerSecond: state.Downloading?.bytes_per_second ?? null,
    remainingSeconds: state.Downloading?.remaining_seconds ?? null,
    stalled: state.Downloading?.stalled ?? false,
  };
}

export const resourceStateLabels = {
  ready: msg({ comment: "模型资源已全部就绪", message: "已就绪" }),
  missing: msg({ comment: "模型资源尚未下载", message: "未下载" }),
  partial: msg({ comment: "模型资源部分已就绪", message: "部分就绪" }),
  paused: msg({
    comment: "下载已停止，断点保留，可手动继续",
    message: "已暂停",
  }),
  downloading: msg({ comment: "模型资源下载进行中", message: "下载中" }),
} as const;

export const failureLabels = {
  Network: msg({ comment: "网络传输失败", message: "网络失败" }),
  Auth: msg({ comment: "下载源凭据缺失或被拒绝", message: "鉴权失败" }),
  RateLimited: msg({ comment: "下载源限流", message: "被限流" }),
  NotFound: msg({ comment: "清单钉住的远端文件缺失", message: "远端缺失" }),
  Disk: msg({ comment: "模型资源无法写入磁盘", message: "磁盘写入失败" }),
  Cache: msg({ comment: "本地缓存异常", message: "缓存异常" }),
  PlanChanged: msg({
    comment: "资源准备需要重新确认",
    message: "准备计划已变化",
  }),
  Busy: msg({ comment: "其他准备任务持有资源锁", message: "资源正在使用" }),
  Integrity: msg({
    comment: "固定资源或配方验证失败",
    message: "资源校验失败",
  }),
  Internal: msg({ comment: "引擎内部错误", message: "内部错误" }),
} as const;

export type FailureKind = keyof typeof failureLabels;

export function failureKind(state: ResourceState): FailureKind | null {
  return typeof state === "string" ? null : (state.Failed?.error ?? null);
}

export type StateStyle = "ok" | "idle" | "busy" | "error";

/** 状态的简短文案与样式类（列表徽标用）。 */
export function stateLabel(state: ResourceState): {
  kind: StateStyle;
  label: ReturnType<typeof msg>;
} {
  switch (variantOf(state)) {
    case "Ready":
      return { kind: "ok", label: resourceStateLabels.ready };
    case "Missing":
      return { kind: "idle", label: resourceStateLabels.missing };
    case "Partial":
      return { kind: "idle", label: resourceStateLabels.partial };
    case "Paused":
      return { kind: "idle", label: resourceStateLabels.paused };
    case "Preparing":
      return {
        kind: "busy",
        label:
          preparationPhaseLabels[
            typeof state !== "string" && state.Preparing
              ? state.Preparing.phase
              : "Verifying"
          ],
      };
    case "Downloading":
      return { kind: "busy", label: resourceStateLabels.downloading };
    case "Failed": {
      const failure = failureKind(state);
      return {
        kind: "error",
        label: failure ? failureLabels[failure] : failureLabels.Internal,
      };
    }
  }
}

/** 下载进度百分比（0-100）；未知总量返回 null。 */
export function downloadPercent(state: ResourceState): number | null {
  const progress =
    typeof state === "string" ? null : (state.Downloading ?? state.Paused);
  if (
    progress?.downloaded_bytes == null ||
    progress.total_bytes == null ||
    progress.total_bytes <= 0
  )
    return null;
  return Math.min(
    100,
    Math.max(0, (progress.downloaded_bytes / progress.total_bytes) * 100),
  );
}

/** InsufficientSpace 结果的负载（其余结果是裸字符串）。 */
export function insufficientSpace(
  outcome: PrepareOutcome,
): { available: number; required: number } | null {
  if (typeof outcome !== "string" && "InsufficientSpace" in outcome) {
    const payload = outcome.InsufficientSpace;
    return {
      available: payload.available ?? 0,
      required: payload.required ?? 0,
    };
  }
  return null;
}

export const preparationPhaseLabels = {
  Downloading: msg({ comment: "模型准备阶段", message: "下载中" }),
  Converting: msg({
    comment: "模型准备阶段，在本机转换固定资源",
    message: "转换中",
  }),
  Verifying: msg({ comment: "模型准备阶段，校验所有输出", message: "校验中" }),
  Publishing: msg({
    comment: "模型准备阶段，将完整资源版本设为可用",
    message: "发布中",
  }),
  Cancelling: msg({
    comment: "等待模型准备 worker 停止",
    message: "正在取消…",
  }),
};
