import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import prettyBytes from "pretty-bytes";

import type {
  InferenceDevice,
  ModelEntry,
  PrepareOutcome,
  ResourceState,
} from "@/lib/bindings";

export type { ModelEntry, PrepareOutcome, ResourceState };

export const SENSEVOICE_MODEL_ID = "asr/sensevoice-small-int8";

/** Only choose a row for display. The host resolves the saved preference per request. */
export function transcriptionModels(entries: readonly ModelEntry[]) {
  const available = entries.filter(
    (entry) => entry.purpose === "asr" && entry.available_devices.length > 0,
  );
  const qwen = findModel(available, "asr/qwen3-asr-0.6b");
  const senseVoice = findModel(available, SENSEVOICE_MODEL_ID);
  return {
    qwen,
    senseVoice,
    recommended:
      qwen?.resource === "Ready" ||
      (qwen &&
        hasPreparationFeedback(qwen.resource) &&
        senseVoice &&
        variantOf(senseVoice.resource) === "Missing")
        ? qwen
        : (senseVoice ?? qwen),
  };
}

export function modelCategory({ purpose }: ModelEntry) {
  return purpose === "speech" || purpose === "design" ? purpose : "analysis";
}

/** Design constraints are static. Identity, devices and progress belong to the catalog row. */
export function designEngine(entry: ModelEntry) {
  if (entry.purpose !== "design" || !entry.design) return null;
  return {
    ...entry.design,
    id: entry.model,
    name: entry.name,
    technical_spec: entry.technical_spec,
    devices: entry.available_devices,
    resource: entry.resource,
    ready: entry.resource === "Ready",
    missing_bytes: missingBytes(entry.resource),
  };
}

export type DesignEngineEntry = NonNullable<ReturnType<typeof designEngine>>;

export function designEngines(entries: ModelEntry[]) {
  return entries.map(designEngine).filter((engine) => engine !== null);
}

/** Preserve a manual selection even when its resources or device disappear. */
export function selectDesignEngine(
  engines: DesignEngineEntry[],
  id?: string | null,
) {
  if (id) return engines.find((engine) => engine.id === id);
  const usable = engines.filter((engine) => engine.devices.length > 0);
  return usable.find((engine) => engine.ready) ?? usable[0] ?? engines[0];
}

export function designEngineLabel(engine: DesignEngineEntry, i18n: I18n) {
  const state = engine.devices.length
    ? resourceLabel(engine.resource)
    : msg`无可用设备`;
  return `${engine.name} · ${i18n._(state)}`;
}

export function analysisCapability(entry: ModelEntry) {
  if (entry.purpose === "reference_audio") return msg`提取人声`;
  if (entry.purpose === "prosody") return msg`中文韵律预测`;
  if (entry.purpose === "asr") return msg`语音转写`;
  if (entry.purpose === "voice_analysis") {
    if (entry.model === "speaker-ecapa") return msg`声线特征提取`;
    if (entry.model === "speaker-centers") return msg`真人声线特征库`;
    return entry.model === "speaker-age" ? msg`听感年龄` : msg`声音性别`;
  }
  return msg`情绪分类`;
}

/** 模型条目的稳定标识：`backend/model`。 */
export function modelId(entry: Pick<ModelEntry, "backend" | "model">): string {
  return `${entry.backend}/${entry.model}`;
}

/** Only the purpose suffix is localized. Resource keys stay language independent. */
export function localizedModelName(id: string, fallback: string, i18n: I18n) {
  switch (id) {
    case "qwen/0.6b-customvoice":
      return i18n._(msg`Qwen3 0.6B · 预置`);
    case "qwen/1.7b-customvoice":
      return i18n._(msg`Qwen3 1.7B · 预置`);
    case "qwen/0.6b-base":
      return i18n._(msg`Qwen3 0.6B · 克隆`);
    case "qwen/1.7b-base":
      return i18n._(msg`Qwen3 1.7B · 克隆`);
    case "design/moss-voicedesign":
      return i18n._(msg`MOSS · 音色设计`);
    case "design/qwen-voicedesign":
      return i18n._(msg`Qwen3 · 音色设计`);
    case "voxcpm/2b-q8_0":
      return "VoxCPM 2";
    default:
      return fallback;
  }
}

export function displayModel<
  T extends Pick<ModelEntry, "backend" | "model" | "name"> | null,
>(entry: T, i18n: I18n): T {
  if (!entry) return entry;
  const name = localizedModelName(modelId(entry), entry.name, i18n);
  return name === entry.name ? entry : { ...entry, name };
}

/** 合成设备的展示名：Metal 与 CUDA 用官方写法，CPU 保持大写。 */
export function synthesisDeviceLabel(device: InferenceDevice | string): string {
  if (device === "Cpu" || device === "cpu") return "CPU";
  if (device === "Cuda" || device === "cuda") return "CUDA";
  if (device === "Rocm" || device === "rocm") return "ROCm";
  if (device === "Vulkan" || device === "vulkan") return "Vulkan";
  if (device === "Metal" || device === "metal") return "Metal";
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

/** 字节量的紧凑显示（pretty-bytes）；无效值显示占位符，零字节如实显示。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "—";
  return prettyBytes(bytes);
}

/** 该条目准备资源还需下载的字节量。 */
export function missingBytes(state: ResourceState): number | null {
  if (state === "Ready") return 0;
  const transfer = state.Downloading ?? state.Paused;
  if (transfer) {
    const { total_bytes, downloaded_bytes } = transfer;
    return total_bytes == null || downloaded_bytes == null
      ? null
      : Math.max(0, total_bytes - downloaded_bytes);
  }
  return (
    (state.Missing ?? state.Partial ?? state.Failed)?.missing_bytes ?? null
  );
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
  Auth: msg({ comment: "下载源拒绝匿名访问", message: "访问受限" }),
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

/** These states are already shown in ResourceProgressPanel, including interrupted tasks without counters. */
export function hasPreparationFeedback(state: ResourceState) {
  const variant = variantOf(state);
  return (
    variant === "Downloading" || variant === "Preparing" || variant === "Paused"
  );
}

/** A compact, live phase for pickers and summaries that do not render a meter. */
export function resourceLabel(state: ResourceState) {
  if (typeof state !== "string" && state.Interrupted) return msg`准备已中断`;
  return resourceProgress(state)?.label ?? stateLabel(state).label;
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

/** Model state for both resource lists and detail views. Only the host estimates throughput. */
export function resourceProgress(state: ResourceState) {
  if (typeof state === "string") return null;
  if (state.Preparing) {
    const { phase, component, completed, total } = state.Preparing;
    return {
      unit: "items" as const,
      label: preparationPhaseLabels[phase],
      current: completed,
      total,
      file: component,
      paused: false,
      speed: null,
      remaining: null,
    };
  }
  const transfer = state.Downloading ?? state.Paused;
  if (!transfer) return null;
  const {
    downloaded_bytes: current,
    total_bytes: total,
    current_file: file,
  } = transfer;
  const paused = Boolean(state.Paused);
  const finishing =
    !paused &&
    current != null &&
    total != null &&
    total > 0 &&
    current === total;
  const activity = state.Downloading?.activity;
  const phase = activity?.phase;
  const verifying = activity?.phase === "Verifying";
  const active =
    !paused &&
    !finishing &&
    !state.Downloading?.stalled &&
    (!phase || phase === "Transferring");
  const speed = state.Downloading?.bytes_per_second;
  const eta = state.Downloading?.remaining_seconds;
  const label = paused
    ? resourceStateLabels.paused
    : phase === "Connecting"
      ? msg`连接中`
      : verifying
        ? preparationPhaseLabels.Verifying
        : phase === "Publishing"
          ? preparationPhaseLabels.Publishing
          : finishing
            ? msg`正在完成下载…`
            : resourceStateLabels.downloading;
  return {
    unit: "bytes" as const,
    label,
    current: verifying ? activity.verified_bytes : current,
    total: verifying ? activity.verification_total || null : total,
    file: file?.split(/[\\/]/).pop(),
    paused,
    speed:
      active && speed != null && Number.isFinite(speed) && speed > 0
        ? speed
        : null,
    remaining:
      active && eta != null && Number.isFinite(eta) && eta >= 0 ? eta : null,
  };
}
