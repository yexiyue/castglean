import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BookPlusIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleXIcon,
  FolderIcon,
  LoaderCircleIcon,
  PlusIcon,
  RotateCcwIcon,
  TriangleAlertIcon,
} from "@/components/icons";
import {
  CudaActions,
  CudaDetail,
} from "@/components/models/cuda-runtime-control";
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
import { usePreparationControls } from "@/components/models/prepare-actions";
import {
  ModelRecommendationBlockers,
  type RecommendationKind,
} from "@/components/models/speech-recommendation";
import {
  LlmConnectionList,
  LlmConnectionSkeletons,
} from "@/components/settings/llm-connection-browser";
import { LlmConnectionDialog } from "@/components/settings/llm-connection-dialog";
import { TelemetryPrivacyFields } from "@/components/settings/telemetry-privacy-fields";
import { useLlmConnectionManager } from "@/components/settings/use-llm-connection-manager";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  FieldDescription,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";

import { useCudaRuntime } from "@/hooks/use-cuda-runtime";
import { errorMessage, useEngineSettings } from "@/hooks/use-engine-settings";
import {
  invalidateModelCache,
  useModelResources,
} from "@/hooks/use-model-resources";
import { useTtsRecommendation } from "@/hooks/use-tts-recommendation";

import type {
  ComputeTier,
  DeviceProfile,
  EndpointProbe,
  InferenceDevice,
  Language,
  PreflightReport,
} from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";
import {
  findModel,
  type ModelEntry,
  modelId,
  synthesisDeviceLabel,
} from "@/lib/models";
import { captureAnalyticsEvent, type SetupAction } from "@/lib/telemetry";
import { cn } from "@/lib/utils";
import {
  auxiliaryPreparationReporter,
  useSetupAuxiliaryModels,
} from "./setup-auxiliary-models";
import { SetupModelRow } from "./setup-model-row";

const OFFICIAL_ENDPOINT = "https://huggingface.co";
const MIRROR_ENDPOINT = "https://hf-mirror.com";
const LOW_DISK_GB = 10;
const STEP_NAMES = [
  "environment",
  "local_models",
  "online_llm",
  "ready",
] as const;

type StepIndex = 0 | 1 | 2 | 3;
type EndpointMode = "mirror" | "official" | "custom";
type CheckTone = "loading" | "pass" | "warn" | "fail";

function isValidEndpointUrl(value: string): boolean {
  if (!value.trim()) return true;
  try {
    const url = new URL(value.trim());
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !!url.hostname &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

/** The probe the host ran for this source, in the same words wherever it appears. */
function ProbeStatus({
  probe,
  loading,
}: {
  probe: EndpointProbe | null | undefined;
  loading: boolean;
}) {
  if (loading) {
    return (
      <span className="text-xs text-muted-foreground">
        <Trans>正在探测连通性…</Trans>
      </span>
    );
  }
  if (!probe) return null;
  if (probe.reachable) {
    return (
      <span className="flex items-center gap-1.5 text-xs">
        <CircleCheckIcon aria-hidden="true" className="size-3.5" />
        <Trans>连接正常</Trans>
        {probe.latencyMs != null && (
          <span className="text-muted-foreground tabular-nums">
            {probe.latencyMs} ms
          </span>
        )}
      </span>
    );
  }
  return (
    <span className="flex items-center gap-1.5 text-xs text-warning-foreground">
      <TriangleAlertIcon aria-hidden="true" className="size-3.5" />
      <Trans>当前网络不可达</Trans>
    </span>
  );
}

function formatDeviceSummary(profile: DeviceProfile): string {
  const parts: string[] = [];
  if (profile.chipName) parts.push(profile.chipName);
  if (profile.gpuVramGb != null) {
    parts.push(`${profile.gpuVramGb} GB VRAM`);
  }
  if (profile.totalRamGb != null) {
    parts.push(`${profile.totalRamGb} GB`);
  }
  return parts.join(" · ");
}

function CheckRow({
  tone,
  label,
  detail,
  meta,
  action,
}: {
  tone: CheckTone;
  label: React.ReactNode;
  detail?: React.ReactNode;
  meta?: React.ReactNode;
  action?: React.ReactNode;
}) {
  const icon =
    tone === "loading" ? (
      <LoaderCircleIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground"
      />
    ) : tone === "pass" ? (
      <CircleCheckIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-foreground"
      />
    ) : tone === "warn" ? (
      <TriangleAlertIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-warning-foreground"
      />
    ) : (
      <CircleXIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-destructive"
      />
    );

  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-2 last:pb-2">
      <div className="flex min-w-0 items-start gap-3">
        {icon}
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium">{label}</div>
          {detail && (
            <div className="text-xs leading-5 break-all text-muted-foreground">
              {detail}
            </div>
          )}
        </div>
      </div>
      {(meta || action) && (
        <div className="flex shrink-0 items-center gap-2 text-sm tabular-nums">
          {meta}
          {action}
        </div>
      )}
    </li>
  );
}

export function SetupWizard({
  onComplete,
  onDestination,
  firstRun,
  pending,
  failed,
}: {
  onComplete: () => Promise<boolean>;
  onDestination: (action: SetupAction) => void;
  firstRun: boolean;
  pending: boolean;
  failed: boolean;
}) {
  const { t, i18n } = useLingui();
  const llmFormId = useId();
  const contentRef = useRef<HTMLElement>(null);
  const [step, setStep] = useState<StepIndex>(0);
  const startedTrackedRef = useRef(false);
  const choicesViewed = useRef(false);
  useEffect(() => {
    if (step === 3 && !choicesViewed.current) {
      choicesViewed.current = true;
      captureAnalyticsEvent("setup_voice_options_viewed", {
        first_run: firstRun,
      });
    }
  }, [step, firstRun]);

  useEffect(() => {
    if (startedTrackedRef.current) return;
    startedTrackedRef.current = true;
    captureAnalyticsEvent("setup_started", { first_run: firstRun });
  }, [firstRun]);

  useEffect(() => {
    captureAnalyticsEvent("setup_step_viewed", {
      step: step + 1,
      step_name: STEP_NAMES[step],
    });
  }, [step]);

  // Step 1: Preflight + HF 镜像 + 缓存目录
  const [preflight, setPreflight] = useState<PreflightReport | null>(null);
  const [preflightLoading, setPreflightLoading] = useState(desktop);
  const [preflightError, setPreflightError] = useState<string | null>(null);
  const cuda = useCudaRuntime(step === 0);
  const { settings: engineSettings, setSettings: setEngineSettings } =
    useEngineSettings();
  const [endpointMode, setEndpointMode] = useState<EndpointMode>("official");
  const [customEndpoint, setCustomEndpoint] = useState("");
  // Probed on demand; known sources come from the preflight report instead.
  const [customProbe, setCustomProbe] = useState<EndpointProbe | null>(null);
  const [cacheDirDraft, setCacheDirDraft] = useState<string | null>(null);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [endpointFeedback, setEndpointFeedback] = useState<
    "idle" | "saved" | { error: string }
  >("idle");
  const userTouchedEndpoint = useRef(false);
  const settingsSynced = useRef(false);

  // Step 2: 朗读模型推荐（零配置，按本机算力与内存自动挑选）
  const uiLanguage: Language = i18n.locale.startsWith("en")
    ? "english"
    : "chinese";
  const modelResources = useModelResources("speech");
  const showAuxiliary = step === 1 && !modelResources.error;
  const auxiliary = useSetupAuxiliaryModels(showAuxiliary, firstRun);
  const recommendation = useTtsRecommendation(
    step === 1,
    null,
    null,
    null,
    uiLanguage,
  );
  const [preparation, setPreparation] = useState<{
    model: ModelEntry;
    report: ReturnType<typeof auxiliaryPreparationReporter>;
  } | null>(null);
  const {
    busy: busyModelId,
    actionIssue,
    setActionIssue,
    stopPrepare,
  } = usePreparationControls();

  // Step 3: 在线 LLM 连接
  const llm = useLlmConnectionManager();
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const goToStep = (next: StepIndex) => {
    setStep(next);
    if (contentRef.current) contentRef.current.scrollTop = 0;
  };

  const runPreflight = useCallback(async () => {
    if (!desktop) return;
    setPreflightLoading(true);
    setPreflightError(null);
    try {
      const report = await commands.setupPreflight();
      if (!mounted.current) return;
      setPreflight(report);
    } catch {
      if (mounted.current) setPreflightError(t`环境预检失败，请稍后重试。`);
    } finally {
      if (mounted.current) setPreflightLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void runPreflight();
  }, [runPreflight]);

  useEffect(() => {
    if (!engineSettings || settingsSynced.current) return;
    settingsSynced.current = true;
    const saved = engineSettings.download_endpoint;
    if (saved === MIRROR_ENDPOINT) {
      setEndpointMode("mirror");
    } else if (!saved || saved === OFFICIAL_ENDPOINT) {
      setEndpointMode("official");
    } else {
      setEndpointMode("custom");
      setCustomEndpoint(saved);
    }
  }, [engineSettings]);

  useEffect(() => {
    if (
      !preflight ||
      !engineSettings ||
      userTouchedEndpoint.current ||
      engineSettings.download_endpoint != null
    ) {
      return;
    }
    if (preflight.recommendedEndpoint === MIRROR_ENDPOINT) {
      setEndpointMode("mirror");
    } else if (preflight.recommendedEndpoint === OFFICIAL_ENDPOINT) {
      setEndpointMode("official");
    }
  }, [preflight, engineSettings]);

  const resolvedEndpoint =
    endpointMode === "official"
      ? null
      : endpointMode === "mirror"
        ? MIRROR_ENDPOINT
        : customEndpoint.trim() || null;

  // The host judges a custom source with the same request the known sources get.
  // Only a complete, valid address is probed; an empty draft keeps the save check neutral.
  useEffect(() => {
    setCustomProbe(null);
    if (endpointMode !== "custom") return;
    const endpoint = customEndpoint.trim();
    if (!endpoint || !isValidEndpointUrl(endpoint) || !desktop) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void commands
        .setupProbeEndpoint(endpoint)
        .then((probe) => {
          if (!cancelled) setCustomProbe(probe);
        })
        .catch(() => {
          if (!cancelled) {
            setCustomProbe({
              id: "custom",
              endpoint,
              reachable: false,
              latencyMs: null,
            });
          }
        });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [endpointMode, customEndpoint]);

  const envDirty =
    !!engineSettings &&
    (resolvedEndpoint !== (engineSettings.download_endpoint ?? null) ||
      cacheDirDraft !== null);

  const handlePickCacheDir = async () => {
    if (!isTauri()) return;
    const selected = await open({
      directory: true,
      multiple: false,
      defaultPath:
        cacheDirDraft ?? engineSettings?.cache_dir ?? preflight?.cacheDir,
    });
    if (typeof selected === "string" && selected.trim()) {
      setCacheDirDraft(selected);
      setEndpointFeedback("idle");
    }
  };

  const handleSaveEnvironment = async (): Promise<boolean> => {
    if (!engineSettings) return true;
    if (endpointMode === "custom" && !isValidEndpointUrl(customEndpoint)) {
      setEndpointFeedback({
        error: t`请输入有效的 HTTP/HTTPS 镜像地址。`,
      });
      return false;
    }
    setSavingEndpoint(true);
    setEndpointFeedback("idle");
    try {
      const nextCacheDir = cacheDirDraft ?? engineSettings.cache_dir;
      const cacheChanged = nextCacheDir !== engineSettings.cache_dir;
      // Every pinned resource is public and credentials never reach a mirror, so the
      // first run never asks for one; anything already saved is left untouched.
      const updated = await commands.updateEngineSettings(
        {
          expected_revision: engineSettings.revision,
          cache_dir: nextCacheDir,
          data_dir: engineSettings.data_dir,
          app_cache_dir: engineSettings.app_cache_dir,
          download_endpoint: resolvedEndpoint,
          download_token: { kind: "keep" },
        },
        crypto.randomUUID(),
      );
      setEngineSettings(updated);
      setCacheDirDraft(null);
      setEndpointFeedback("saved");
      captureAnalyticsEvent("setup_endpoint_saved", {
        endpoint_type: endpointMode,
      });
      if (cacheChanged) {
        invalidateModelCache();

        void runPreflight();
      }
      return true;
    } catch (cause) {
      setEndpointFeedback({ error: errorMessage(cause) });
      return false;
    } finally {
      setSavingEndpoint(false);
    }
  };

  const recommendedItems = useMemo(() => {
    const items: Array<{
      entry: ModelEntry;
      kind: RecommendationKind;
      device: InferenceDevice;
    }> = [];
    const rec = recommendation.recommendation;
    if (!rec) return items;
    const primaryEntry = rec.primary
      ? findModel(modelResources.entries, modelId(rec.primary))
      : undefined;
    if (rec.primary && primaryEntry) {
      items.push({
        entry: primaryEntry,
        kind: "primary",
        device: rec.primary.device,
      });
    }
    const lighterEntry = rec.lighter
      ? findModel(modelResources.entries, modelId(rec.lighter))
      : undefined;
    if (
      rec.lighter &&
      lighterEntry &&
      (!primaryEntry || modelId(lighterEntry) !== modelId(primaryEntry))
    ) {
      items.push({
        entry: lighterEntry,
        kind: "lighter",
        device: rec.lighter.device,
      });
    }
    return items;
  }, [modelResources.entries, recommendation.recommendation]);

  const activeProfile =
    recommendation.recommendation?.deviceProfile ?? preflight?.deviceProfile;

  const tierHint = (tier: ComputeTier): string => {
    switch (tier) {
      case "ultra":
        return t`高算力设备，优先推荐高表现力朗读模型`;
      case "high":
        return t`中高算力设备，平衡朗读自然度与生成速度`;
      case "standard":
        return t`优先保证流畅生成与快速起播`;
      case "compact":
        return t`当前可用内存较紧，优先推荐轻量流畅模型`;
    }
  };

  const modelSummary = (
    entry: ModelEntry,
    kind: RecommendationKind,
  ): string => {
    if (kind === "lighter") {
      return t`更省空间、生成更快，适合快速试听与流畅朗读`;
    }
    if (entry.capabilities.narration_style) {
      return t`表现力丰富，支持按段落情绪自动调整朗读语气`;
    }
    return t`体积轻巧、启动快，日常听书流畅稳定`;
  };

  const speechReady = modelResources.entries.filter(
    (entry) => entry.resource === "Ready",
  ).length;
  const catalogError = modelResources.error;
  const catalogPending = !modelResources.hasSnapshot;
  const rowActions = {
    busyModelId,
    actionIssue,
    onPrepare: (model: ModelEntry) => {
      setActionIssue(null);
      setPreparation({
        model,
        report: auxiliaryPreparationReporter(model, firstRun),
      });
    },
    onStop: stopPrepare,
    onOpenEndpointSettings: () => goToStep(0),
  };

  const llmCount = llm.snapshot?.connections.length ?? 0;
  const finishing = useRef(false);
  const finish = async (action: SetupAction) => {
    if (pending || finishing.current) return;
    finishing.current = true;
    captureAnalyticsEvent("setup_voice_action_selected", {
      action,
      first_run: firstRun,
    });
    if (await onComplete()) {
      captureAnalyticsEvent("setup_completed", {
        action,
        first_run: firstRun,
        speech_models_ready: speechReady,
        llm_configured: llmCount > 0,
      });
      onDestination(action);
    }
    finishing.current = false;
  };
  const lowDisk =
    preflight?.diskFreeGb != null && preflight.diskFreeGb < LOW_DISK_GB;
  const displayedCacheDir =
    cacheDirDraft ?? engineSettings?.cache_dir ?? preflight?.cacheDir ?? "—";

  // Each row shows the probe the host actually ran, so the choice and its status agree.
  const sourceRows: Array<{
    mode: EndpointMode;
    endpoint: string | null;
    probe: EndpointProbe | null | undefined;
  }> = [
    {
      mode: "official",
      endpoint: OFFICIAL_ENDPOINT,
      probe: preflight?.sources.find((probe) => probe.id === "official"),
    },
    {
      mode: "mirror",
      endpoint: MIRROR_ENDPOINT,
      probe: preflight?.sources.find((probe) => probe.id === "mirror"),
    },
    { mode: "custom", endpoint: null, probe: customProbe },
  ];

  const steps = [
    {
      label: t`环境与镜像`,
      hint:
        endpointMode === "mirror"
          ? "hf-mirror.com"
          : endpointMode === "official"
            ? "huggingface.co"
            : t`自定义镜像`,
    },
    {
      label: t`本地模型`,
      hint:
        !catalogError && !catalogPending && (speechReady || auxiliary.ready)
          ? t`朗读 ${speechReady} · 辅助 ${auxiliary.ready}`
          : t`可选`,
    },
    {
      label: t`在线 LLM`,
      hint: llmCount > 0 ? t`已配置 ${llmCount} 个` : t`可选`,
    },
    {
      label: t`开始使用`,
      hint: t`确认并进入`,
    },
  ];

  const advanceTo = async (next: StepIndex) => {
    if (savingEndpoint || next === step) return;
    if (step === 0 && envDirty) {
      const ok = await handleSaveEnvironment();
      if (!ok) return;
    }
    goToStep(next);
  };

  return (
    <section
      aria-label={t`初始设置向导`}
      className="flex size-full min-h-0 min-w-0 flex-col bg-card md:flex-row"
    >
      <nav
        aria-label={t`引导步骤`}
        className="grid shrink-0 grid-cols-2 gap-1 border-b border-border/60 bg-sidebar p-3 md:flex md:w-52 md:flex-col md:border-r md:border-b-0"
      >
        {steps.map((item, idx) => {
          const active = idx === step;
          const done = idx < step;
          return (
            <Button
              key={item.label}
              type="button"
              variant={active ? "secondary" : "ghost"}
              aria-current={active ? "step" : undefined}
              onClick={() => void advanceTo(idx as StepIndex)}
              className="h-auto min-h-11 w-full min-w-0 justify-start gap-2.5 px-2.5 py-2 text-left"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "grid size-5 shrink-0 place-items-center rounded-full border text-xs tabular-nums",
                  active
                    ? "border-primary bg-primary text-primary-foreground"
                    : done
                      ? "border-transparent bg-muted text-foreground"
                      : "border-border text-muted-foreground",
                )}
              >
                {done ? <CheckIcon className="size-3" /> : idx + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {item.label}
                </span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {item.hint}
                </span>
              </span>
            </Button>
          );
        })}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <main ref={contentRef} className="min-h-0 flex-1 overflow-y-auto p-6">
          <div className="mx-auto w-full max-w-2xl">
            {step === 0 && (
              <div className="space-y-8">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-lg font-semibold">
                      <Trans>环境检测与 Hugging Face 镜像</Trans>
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      <Trans>
                        检测本机环境、缓存空间与下载源连通性，默认推荐使用更快的端点。
                      </Trans>
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={preflightLoading || cuda.busy}
                    onClick={() => {
                      void runPreflight();
                      if (cuda.visible) void cuda.refresh();
                    }}
                  >
                    <RotateCcwIcon data-icon="inline-start" />
                    <Trans>重新检测</Trans>
                  </Button>
                </div>

                {preflightError && (
                  <Alert variant="destructive">
                    <AlertDescription>{preflightError}</AlertDescription>
                  </Alert>
                )}

                <section aria-label={t`系统预检`} className="space-y-2">
                  <h3 className="text-xs font-medium text-muted-foreground">
                    <Trans>系统预检</Trans>
                  </h3>
                  <ul className="divide-y divide-border/60 border-y border-border/60">
                    <CheckRow
                      tone={preflightLoading ? "loading" : "pass"}
                      label={<Trans>运行环境</Trans>}
                      detail={
                        preflight
                          ? [
                              `${preflight.os} (${preflight.arch})`,
                              formatDeviceSummary(preflight.deviceProfile),
                            ]
                              .filter(Boolean)
                              .join(" · ")
                          : t`正在读取设备信息…`
                      }
                      meta={
                        preflight &&
                        preflight.deviceProfile.accelerator !== "Cuda" ? (
                          <Badge
                            variant={
                              preflight.deviceProfile.accelerator === "Cpu"
                                ? "outline"
                                : "secondary"
                            }
                          >
                            {synthesisDeviceLabel(
                              preflight.deviceProfile.accelerator,
                            )}
                          </Badge>
                        ) : null
                      }
                    />
                    {cuda.visible && (
                      <CheckRow
                        tone={
                          cuda.busy
                            ? "loading"
                            : cuda.status?.kind === "failed"
                              ? "fail"
                              : cuda.status?.kind === "ready"
                                ? "pass"
                                : "warn"
                        }
                        label={<Trans>NVIDIA CUDA 加速</Trans>}
                        detail={<CudaDetail cuda={cuda} />}
                        action={<CudaActions cuda={cuda} recheck={false} />}
                      />
                    )}
                    <CheckRow
                      tone={
                        preflightLoading ? "loading" : lowDisk ? "warn" : "pass"
                      }
                      label={<Trans>模型缓存目录</Trans>}
                      detail={
                        <>
                          <span className="font-mono">{displayedCacheDir}</span>
                          {lowDisk && (
                            <span className="mt-0.5 block text-warning-foreground">
                              <Trans>
                                剩余空间不足 {LOW_DISK_GB}{" "}
                                GB，下载大型模型可能失败，建议更换目录。
                              </Trans>
                            </span>
                          )}
                        </>
                      }
                      meta={
                        preflight?.diskFreeGb != null ? (
                          <span
                            className={cn(
                              "font-medium",
                              lowDisk && "text-warning-foreground",
                            )}
                          >
                            {preflight.diskFreeGb} GB
                          </span>
                        ) : null
                      }
                      action={
                        isTauri() ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => void handlePickCacheDir()}
                          >
                            <FolderIcon data-icon="inline-start" />
                            <Trans>更改目录</Trans>
                          </Button>
                        ) : null
                      }
                    />
                  </ul>
                </section>

                <FieldSet className="gap-0">
                  <FieldLegend
                    variant="label"
                    className="mb-2 text-xs font-medium text-muted-foreground"
                  >
                    <Trans>下载源配置</Trans>
                  </FieldLegend>
                  <FieldDescription className="mb-2">
                    <Trans>所有本地模型共用此下载源和缓存目录。</Trans>
                  </FieldDescription>
                  <RadioGroup
                    value={endpointMode}
                    onValueChange={(value) => {
                      userTouchedEndpoint.current = true;
                      setEndpointMode(value as EndpointMode);
                      setEndpointFeedback("idle");
                    }}
                    className="divide-y divide-border/60 border-y border-border/60"
                    aria-label={t`Hugging Face 端点`}
                  >
                    {sourceRows.map((row) => {
                      const selected = endpointMode === row.mode;
                      const recommended =
                        row.endpoint != null &&
                        preflight?.recommendedEndpoint === row.endpoint;
                      return (
                        <FieldLabel
                          key={row.mode}
                          htmlFor={`setup-endpoint-${row.mode}`}
                          className={cn(
                            "flex w-full cursor-pointer items-start gap-3.5 px-1 py-3.5 text-left",
                            selected ? "bg-muted/40" : "hover:bg-muted/20",
                          )}
                        >
                          <RadioGroupItem
                            id={`setup-endpoint-${row.mode}`}
                            value={row.mode}
                            className="mt-0.5"
                          />
                          <span className="min-w-0 flex-1 space-y-1.5">
                            <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                              {row.mode === "official" ? (
                                <Trans>官方源</Trans>
                              ) : row.mode === "mirror" ? (
                                <Trans>社区镜像</Trans>
                              ) : (
                                <Trans>自定义镜像</Trans>
                              )}
                              {row.endpoint && (
                                <span className="font-mono text-xs font-normal text-muted-foreground">
                                  {hostOf(row.endpoint)}
                                </span>
                              )}
                              {recommended && (
                                <Badge variant="secondary">
                                  <Trans>推荐</Trans>
                                </Badge>
                              )}
                            </span>
                            <span className="block text-xs leading-5 text-muted-foreground">
                              {row.mode === "official" ? (
                                <Trans>需要能直接访问官方站点。</Trans>
                              ) : row.mode === "mirror" ? (
                                <Trans>
                                  第三方公益镜像，下载请求会经过它。
                                </Trans>
                              ) : (
                                <Trans>
                                  填写兼容 Hugging Face 接口的镜像地址。
                                </Trans>
                              )}
                            </span>
                            {row.mode === "custom" && selected && (
                              <Input
                                id="setup-custom-endpoint"
                                value={customEndpoint}
                                onChange={(event) => {
                                  userTouchedEndpoint.current = true;
                                  setCustomEndpoint(event.target.value);
                                  setEndpointFeedback("idle");
                                }}
                                placeholder="https://hf-mirror.com"
                                aria-label={t`自定义镜像地址`}
                                onClick={(event) => event.stopPropagation()}
                              />
                            )}
                          </span>
                          <span className="shrink-0 self-center">
                            <ProbeStatus
                              probe={row.probe}
                              loading={
                                row.mode !== "custom" && preflightLoading
                              }
                            />
                          </span>
                        </FieldLabel>
                      );
                    })}
                  </RadioGroup>

                  <div className="mt-3 flex flex-wrap items-center gap-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={savingEndpoint || !engineSettings || !envDirty}
                      onClick={() => void handleSaveEnvironment()}
                    >
                      {savingEndpoint ? t`保存中…` : t`应用配置`}
                    </Button>
                    {endpointFeedback === "saved" && (
                      <span className="text-xs text-muted-foreground">
                        <Trans>已保存，后续下载立即生效。</Trans>
                      </span>
                    )}
                    {typeof endpointFeedback === "object" && (
                      <span className="text-xs text-destructive">
                        {endpointFeedback.error}
                      </span>
                    )}
                  </div>
                </FieldSet>

                <TelemetryPrivacyFields variant="wizard" />
              </div>
            )}

            {step === 1 && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-1">
                    <h2 className="text-lg font-semibold">
                      <Trans>本地模型</Trans>
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      <Trans>
                        按需下载朗读模型和辅助资源，进入下一步后仍会继续下载。
                      </Trans>
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Link
                      to="/models"
                      className={buttonVariants({
                        size: "sm",
                        variant: "ghost",
                      })}
                    >
                      <Trans>模型中心</Trans>
                    </Link>
                  </div>
                </div>

                {activeProfile && (
                  <p
                    data-slot="setup-device-summary"
                    className="text-xs leading-5 text-muted-foreground tabular-nums"
                  >
                    {[
                      activeProfile.chipName,
                      synthesisDeviceLabel(activeProfile.accelerator),
                      activeProfile.gpuVramGb != null
                        ? `${activeProfile.gpuVramGb} GB VRAM`
                        : activeProfile.totalRamGb != null
                          ? `${activeProfile.totalRamGb} GB`
                          : null,
                      tierHint(activeProfile.tier),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}

                {modelResources.error || recommendation.failed ? (
                  <Alert variant="destructive">
                    <AlertDescription className="flex items-center justify-between gap-2">
                      <Trans>无法读取模型目录</Trans>
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void modelResources.refresh();
                          recommendation.retry();
                        }}
                      >
                        <Trans>重试</Trans>
                      </Button>
                    </AlertDescription>
                  </Alert>
                ) : (modelResources.loading || recommendation.pending) &&
                  !recommendedItems.length ? (
                  <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
                    <LoaderCircleIcon className="size-4 animate-spin" />
                    <Trans>正在读取模型目录…</Trans>
                  </div>
                ) : !recommendedItems.length ? (
                  recommendation.recommendation?.blockers.length ? (
                    <div
                      data-slot="setup-recommendation-blocked"
                      className="space-y-3 border-y border-border/60 py-4 text-sm text-muted-foreground"
                    >
                      <p>
                        <ModelRecommendationBlockers
                          blockers={recommendation.recommendation.blockers}
                        />
                      </p>
                      {recommendation.recommendation.blockers.includes(
                        "disk",
                      ) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => goToStep(0)}
                        >
                          <FolderIcon data-icon="inline-start" />
                          <Trans>更改缓存目录</Trans>
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      <Trans>当前版本没有可用的本地模型。</Trans>
                    </p>
                  )
                ) : (
                  <ul className="divide-y divide-border/60 border-y border-border/60">
                    {recommendedItems.map(({ entry, kind, device }) => (
                      <SetupModelRow
                        key={modelId(entry)}
                        entry={entry}
                        recommendationKind={kind}
                        device={device}
                        summary={modelSummary(entry, kind)}
                        actions={rowActions}
                      />
                    ))}
                  </ul>
                )}

                {showAuxiliary &&
                  auxiliary.groups.map(({ title, hint, items }) => (
                    <section
                      key={title}
                      aria-label={title}
                      className="space-y-2"
                    >
                      <h3 className="text-sm font-semibold">{title}</h3>
                      {hint && (
                        <p className="text-xs text-muted-foreground">{hint}</p>
                      )}
                      <ul className="divide-y divide-border/60 border-t border-border/60">
                        {items.map(({ entry, title: label, summary }) => (
                          <SetupModelRow
                            key={modelId(entry)}
                            entry={entry}
                            title={label}
                            summary={summary}
                            actions={rowActions}
                          />
                        ))}
                      </ul>
                    </section>
                  ))}
              </div>
            )}

            {step === 2 && (
              <div className="space-y-8">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-lg font-semibold">
                      <Trans>在线 LLM</Trans>
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      <Trans>
                        连接在线服务，用于角色识别和对白分析。也可以稍后在设置中添加。
                      </Trans>
                    </p>
                  </div>
                  {isTauri() && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={llm.busy || !llm.snapshot}
                      onClick={() => llm.setConnectionDialog({ kind: "add" })}
                    >
                      <PlusIcon data-icon="inline-start" />
                      <Trans>添加连接</Trans>
                    </Button>
                  )}
                </div>

                {llm.error && (
                  <Alert variant="destructive">
                    <AlertDescription>{llm.error}</AlertDescription>
                  </Alert>
                )}

                {llm.readError && !llm.snapshot && (
                  <Alert variant="destructive">
                    <AlertDescription className="flex items-center justify-between gap-2">
                      <span>{llm.readError}</span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void llm.readConnections()}
                      >
                        <Trans>重试</Trans>
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}

                <section aria-label={t`在线 LLM 连接`} className="space-y-3">
                  {llm.readingConnections && !llm.snapshot ? (
                    <LlmConnectionSkeletons />
                  ) : llm.snapshot ? (
                    <LlmConnectionList
                      idPrefix={llmFormId}
                      snapshot={llm.snapshot}
                      busy={llm.busy}
                      onOpen={(connectionId, selectedModelId) => {
                        llm.setError(null);
                        llm.setConnectionDialog({
                          kind: "edit",
                          connectionId,
                          modelId: selectedModelId,
                        });
                      }}
                      onEdit={(connection) => {
                        llm.setError(null);
                        llm.setConnectionDialog({
                          kind: "edit",
                          connectionId: connection.id,
                          expandAdvanced: true,
                        });
                      }}
                      onDelete={(connection) =>
                        llm.deleteConnection(connection)
                      }
                    />
                  ) : null}
                </section>

                <LlmConnectionDialog
                  mode={llm.connectionDialog}
                  active={step === 2}
                  snapshot={llm.snapshot}
                  reasoningCatalog={llm.snapshot?.reasoningCatalog ?? []}
                  defaultModel={llm.snapshot?.defaultModel}
                  probeRun={llm.probeRun}
                  externalBusy={llm.busy}
                  onClose={() => llm.setConnectionDialog(null)}
                  onSnapshot={llm.setSnapshot}
                  onSaved={() => llm.setConnectionDialog(null)}
                  onDefault={(selected) => void llm.setDefaultModel(selected)}
                  onTest={(connection, model) =>
                    void llm.runTests(connection, model)
                  }
                  onCancelTest={llm.stopTests}
                  onDelete={(connection) => llm.deleteConnection(connection)}
                />
              </div>
            )}

            {step === 3 && (
              <div className="space-y-6">
                <div className="space-y-1">
                  <h2 className="text-lg font-semibold">
                    <Trans>准备就绪</Trans>
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    <Trans>
                      随时可以在「设置」或「模型中心」调整下载源、补齐模型或配置
                      LLM。现在可以导入第一本小说，或直接进入书架。
                    </Trans>
                  </p>
                </div>

                <ul className="divide-y divide-border/60 border-y border-border/60">
                  <CheckRow
                    tone="pass"
                    label={<Trans>HF 下载源</Trans>}
                    detail={
                      <span className="font-mono">
                        {engineSettings?.download_endpoint || OFFICIAL_ENDPOINT}
                      </span>
                    }
                    action={
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => goToStep(0)}
                      >
                        <Trans>修改</Trans>
                      </Button>
                    }
                  />
                  <CheckRow
                    tone={
                      catalogError
                        ? "fail"
                        : catalogPending
                          ? "loading"
                          : speechReady
                            ? "pass"
                            : "warn"
                    }
                    label={<Trans>本地模型</Trans>}
                    detail={
                      catalogError ? (
                        t`无法读取模型目录`
                      ) : catalogPending ? (
                        t`正在读取模型目录…`
                      ) : (
                        <>
                          <div>
                            {speechReady > 0
                              ? t`已就绪 ${speechReady} 个朗读模型`
                              : t`尚未下载朗读模型，稍后可在模型中心准备`}
                          </div>
                          {auxiliary.total > 0 && (
                            <div>
                              <Trans>
                                辅助资源已就绪 {auxiliary.ready} /{" "}
                                {auxiliary.total} 项
                              </Trans>
                            </div>
                          )}
                        </>
                      )
                    }
                    action={
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => goToStep(1)}
                      >
                        <Trans>修改</Trans>
                      </Button>
                    }
                  />
                  <CheckRow
                    tone={llmCount > 0 ? "pass" : "warn"}
                    label={<Trans>在线 LLM 连接</Trans>}
                    detail={
                      llmCount > 0
                        ? t`已配置 ${llmCount} 个连接`
                        : t`已跳过，稍后可在设置中配置`
                    }
                    action={
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => goToStep(2)}
                      >
                        <Trans>修改</Trans>
                      </Button>
                    }
                  />
                </ul>

                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <Button
                    size="lg"
                    disabled={pending}
                    onClick={() => void finish("import_first_book")}
                  >
                    <BookPlusIcon data-icon="inline-start" />
                    <Trans>导入第一本小说</Trans>
                  </Button>
                  <Button
                    size="lg"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void finish("enter_library")}
                  >
                    <Trans>进入书架</Trans>
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm text-muted-foreground">
                    <Trans>也可以先选声音</Trans>
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => void finish("create_voice")}
                  >
                    <Trans>创建自己的声音</Trans>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    onClick={() => void finish("official_voices")}
                  >
                    <Trans>获取官方音色</Trans>
                  </Button>
                </div>
              </div>
            )}
          </div>
        </main>

        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-border/60 px-6 py-3.5">
          <Button
            type="button"
            variant="ghost"
            disabled={pending || step === 0}
            onClick={() => goToStep(Math.max(0, step - 1) as StepIndex)}
          >
            <Trans>上一步</Trans>
          </Button>
          {failed && (
            <p className="text-sm text-destructive" role="alert">
              <Trans>未能保存初始设置，请重试。</Trans>
            </p>
          )}
          {step < 3 ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={savingEndpoint}
                className="text-muted-foreground"
                onClick={() => {
                  captureAnalyticsEvent("setup_skipped", {
                    first_run: firstRun,
                    step: step + 1,
                    step_name: STEP_NAMES[step],
                  });
                  goToStep(Math.min(3, step + 1) as StepIndex);
                }}
              >
                <Trans>跳过此步</Trans>
              </Button>
              <Button
                type="button"
                disabled={savingEndpoint}
                onClick={() => void advanceTo((step + 1) as StepIndex)}
              >
                <Trans>下一步</Trans>
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              disabled={pending}
              onClick={() => void finish("finish")}
            >
              <Trans>完成设置</Trans>
            </Button>
          )}
        </footer>
      </div>

      {preparation && (
        <ModelPreparationDialog
          model={preparation.model}
          onClose={() => setPreparation(null)}
          onStarted={(outcome) => {
            setPreparation(null);
            if (outcome === "AlreadyReady") void modelResources.refresh();
            preparation.report?.(outcome);
          }}
        />
      )}
    </section>
  );
}
