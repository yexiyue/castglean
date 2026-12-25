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
import { ModelPreparationDialog } from "@/components/models/model-preparation-dialog";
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
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@/components/ui/segmented-control";
import { errorMessage, useEngineSettings } from "@/hooks/use-engine-settings";
import {
  invalidateModelCache,
  useModelResources,
} from "@/hooks/use-model-resources";
import type { PreflightReport } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";
import {
  modelCategory,
  type ModelEntry,
  modelId,
  variantOf,
} from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { cn } from "@/lib/utils";
import { SetupModelRow } from "./setup-model-row";

const OFFICIAL_ENDPOINT = "https://huggingface.co";
const MIRROR_ENDPOINT = "https://hf-mirror.com";
const LOW_DISK_GB = 10;
const STEP_NAMES = [
  "environment",
  "speech_models",
  "llm_analysis",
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

function sortSpeechModels(
  entries: readonly ModelEntry[],
  preferMetal: boolean,
  showAll: boolean,
): ModelEntry[] {
  const priority = (entry: ModelEntry): number => {
    const isVoxcpm = entry.backend === "voxcpm";
    const isQwen = entry.backend === "qwen";
    const base = isVoxcpm ? 0 : isQwen ? 10 : 50;
    const hasMetal = entry.available_devices.includes("Metal");
    const metalBoost = preferMetal && hasMetal ? 0 : 2;
    return base + metalBoost;
  };
  return entries
    .filter(
      (entry) =>
        modelCategory(entry) === "speech" &&
        (showAll || entry.backend === "voxcpm" || entry.backend === "qwen"),
    )
    .sort((left, right) => priority(left) - priority(right));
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
  onImportFirstBook,
}: {
  onComplete: () => void;
  onImportFirstBook: () => void;
}) {
  const { t } = useLingui();
  const llmFormId = useId();
  const contentRef = useRef<HTMLElement>(null);
  const [step, setStep] = useState<StepIndex>(0);
  const startedTrackedRef = useRef(false);

  useEffect(() => {
    if (startedTrackedRef.current) return;
    startedTrackedRef.current = true;
    captureAnalyticsEvent("setup_started", {});
  }, []);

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
  const { settings: engineSettings, setSettings: setEngineSettings } =
    useEngineSettings();
  const [endpointMode, setEndpointMode] = useState<EndpointMode>("official");
  const [customEndpoint, setCustomEndpoint] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [cacheDirDraft, setCacheDirDraft] = useState<string | null>(null);
  const [savingEndpoint, setSavingEndpoint] = useState(false);
  const [endpointFeedback, setEndpointFeedback] = useState<
    "idle" | "saved" | { error: string }
  >("idle");
  const userTouchedEndpoint = useRef(false);
  const settingsSynced = useRef(false);

  // Step 2: 语音合成模型下载
  const modelResources = useModelResources("all");
  const [showAllSpeech, setShowAllSpeech] = useState(false);
  const [preparingModel, setPreparingModel] = useState<ModelEntry | null>(null);
  const [busyModelId, setBusyModelId] = useState<string | null>(null);
  const [modelActionError, setModelActionError] = useState<string | null>(null);

  // Step 3: 在线 LLM 连接 + 本地分析模型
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
    } catch (cause) {
      if (mounted.current) {
        setPreflightError(
          cause instanceof Error ? cause.message : t`环境预检失败，请稍后重试。`,
        );
      }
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

  const envDirty =
    !!engineSettings &&
    (resolvedEndpoint !== (engineSettings.download_endpoint ?? null) ||
      cacheDirDraft !== null ||
      tokenDraft.trim().length > 0);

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
      const trimmedToken = tokenDraft.trim();
      const updated = await commands.updateEngineSettings(
        {
          expected_revision: engineSettings.revision,
          cache_dir: nextCacheDir,
          data_dir: engineSettings.data_dir,
          app_cache_dir: engineSettings.app_cache_dir,
          download_endpoint: resolvedEndpoint,
          download_token: trimmedToken
            ? { kind: "replace", value: trimmedToken }
            : { kind: "keep" },
        },
        crypto.randomUUID(),
      );
      setEngineSettings(updated);
      setTokenDraft("");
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

  const speechModels = useMemo(
    () =>
      sortSpeechModels(
        modelResources.entries,
        preflight?.metalSupported ?? false,
        showAllSpeech,
      ),
    [modelResources.entries, preflight?.metalSupported, showAllSpeech],
  );

  const analysisModels = useMemo(
    () =>
      modelResources.entries.filter(
        (entry) => modelCategory(entry) === "analysis",
      ),
    [modelResources.entries],
  );

  const allSpeechReadyCount = useMemo(
    () =>
      modelResources.entries.filter(
        (entry) =>
          modelCategory(entry) === "speech" &&
          variantOf(entry.resource) === "Ready",
      ).length,
    [modelResources.entries],
  );

  const stopModelPrepare = async (
    entry: ModelEntry,
    action: "pause" | "cancel",
  ) => {
    const id = modelId(entry);
    setModelActionError(null);
    setBusyModelId(id);
    try {
      if (action === "pause") {
        await commands.pausePrepare(entry.backend, entry.model);
      } else {
        await commands.cancelPrepare(entry.backend, entry.model);
      }
    } catch {
      setModelActionError(
        action === "pause"
          ? t`暂停下载失败，请重试。`
          : t`取消下载失败，请重试。`,
      );
    } finally {
      setBusyModelId((current) => (current === id ? null : current));
    }
  };

  const llmCount = llm.snapshot?.connections.length ?? 0;
  const lowDisk =
    preflight?.diskFreeGb != null && preflight.diskFreeGb < LOW_DISK_GB;
  const displayedCacheDir =
    cacheDirDraft ?? engineSettings?.cache_dir ?? preflight?.cacheDir ?? "—";

  const endpointOptions: readonly SegmentedControlOption<EndpointMode>[] = [
    { value: "mirror", label: t`国内镜像` },
    { value: "official", label: t`官方源` },
    { value: "custom", label: t`自定义` },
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
      label: t`语音模型`,
      hint:
        allSpeechReadyCount > 0
          ? t`已就绪 ${allSpeechReadyCount} 个`
          : t`推荐 VoxCPM / Qwen`,
    },
    {
      label: t`LLM 与分析`,
      hint: llmCount > 0 ? t`已配置 ${llmCount} 个` : t`可选`,
    },
    {
      label: t`开始使用`,
      hint: t`确认并进入`,
    },
  ];

  const handleNext = async () => {
    if (step === 0 && envDirty) {
      const ok = await handleSaveEnvironment();
      if (!ok) return;
    }
    goToStep(Math.min(3, step + 1) as StepIndex);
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
              onClick={() => goToStep(idx as StepIndex)}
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
        <main
          ref={contentRef}
          className="min-h-0 flex-1 overflow-y-auto p-6"
        >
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
                    disabled={preflightLoading}
                    onClick={() => void runPreflight()}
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
                          ? `${preflight.os} (${preflight.arch})`
                          : t`正在读取设备信息…`
                      }
                      meta={
                        preflight?.metalSupported ? (
                          <Badge variant="secondary">Metal</Badge>
                        ) : null
                      }
                    />
                    <CheckRow
                      tone={
                        preflightLoading
                          ? "loading"
                          : lowDisk
                            ? "warn"
                            : "pass"
                      }
                      label={<Trans>模型缓存目录</Trans>}
                      detail={
                        <>
                          <span className="font-mono">{displayedCacheDir}</span>
                          {lowDisk && (
                            <span className="mt-0.5 block text-warning-foreground">
                              <Trans>
                                剩余空间不足 {LOW_DISK_GB} GB，下载大型语音模型可能失败，建议更换目录。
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
                    <CheckRow
                      tone={
                        preflightLoading
                          ? "loading"
                          : preflight?.official.reachable
                            ? "pass"
                            : "warn"
                      }
                      label="Hugging Face (huggingface.co)"
                      detail={
                        preflightLoading
                          ? t`正在探测连通性…`
                          : preflight?.official.reachable
                            ? t`连接正常`
                            : t`当前网络不可达，可切换下方国内镜像`
                      }
                      meta={
                        preflight?.official.reachable &&
                        preflight.official.latencyMs != null
                          ? `${preflight.official.latencyMs} ms`
                          : null
                      }
                    />
                    <CheckRow
                      tone={
                        preflightLoading
                          ? "loading"
                          : preflight?.mirror.reachable
                            ? "pass"
                            : "warn"
                      }
                      label={<Trans>社区镜像 (hf-mirror.com)</Trans>}
                      detail={
                        preflightLoading
                          ? t`正在探测连通性…`
                          : preflight?.mirror.reachable
                            ? t`连接正常`
                            : t`当前网络不可达`
                      }
                      meta={
                        preflight?.mirror.reachable &&
                        preflight.mirror.latencyMs != null
                          ? `${preflight.mirror.latencyMs} ms`
                          : null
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
                  <FieldGroup className="gap-0 divide-y divide-border/60 border-y border-border/60">
                    <Field orientation="responsive" className="py-3.5">
                      <FieldContent>
                        <FieldLabel id="setup-endpoint-label">
                          <Trans>Hugging Face 端点</Trans>
                        </FieldLabel>
                        <FieldDescription>
                          <Trans>
                            控制模型权重的下载源，随时可在「设置 → 存储位置」中更改。
                          </Trans>
                        </FieldDescription>
                      </FieldContent>
                      <div className="min-w-0 shrink-0">
                        <SegmentedControl
                          id="setup-endpoint"
                          size="sm"
                          options={endpointOptions}
                          value={endpointMode}
                          onValueChange={(value) => {
                            userTouchedEndpoint.current = true;
                            setEndpointMode(value);
                            setEndpointFeedback("idle");
                          }}
                          aria-labelledby="setup-endpoint-label"
                        />
                      </div>
                    </Field>

                    {endpointMode === "custom" && (
                      <Field className="py-3.5">
                        <FieldLabel htmlFor="setup-custom-endpoint">
                          <Trans>自定义镜像地址</Trans>
                        </FieldLabel>
                        <Input
                          id="setup-custom-endpoint"
                          value={customEndpoint}
                          onChange={(event) => {
                            userTouchedEndpoint.current = true;
                            setCustomEndpoint(event.target.value);
                            setEndpointFeedback("idle");
                          }}
                          placeholder="https://hf-mirror.com"
                        />
                      </Field>
                    )}

                    <Field className="py-3.5">
                      <FieldLabel htmlFor="setup-hf-token">
                        <Trans>Hugging Face Token（可选）</Trans>
                      </FieldLabel>
                      <Input
                        id="setup-hf-token"
                        type="password"
                        value={tokenDraft}
                        onChange={(event) => {
                          setTokenDraft(event.target.value);
                          setEndpointFeedback("idle");
                        }}
                        placeholder={
                          engineSettings?.has_download_token
                            ? t`已保存访问凭据（留空保持不变）`
                            : "hf_..."
                        }
                      />
                      <FieldDescription>
                        <Trans>仅用于访问受限模型，不会发往第三方镜像。</Trans>
                      </FieldDescription>
                    </Field>
                  </FieldGroup>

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
              <div className="space-y-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-lg font-semibold">
                      <Trans>语音合成模型</Trans>
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      <Trans>
                        默认推荐 VoxCPM 与 Qwen（macOS 优先 Metal）。下载在后台进行，也可跳过后在模型中心补齐。
                      </Trans>
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={showAllSpeech ? "secondary" : "outline"}
                      aria-pressed={showAllSpeech}
                      onClick={() => setShowAllSpeech((value) => !value)}
                    >
                      {showAllSpeech ? (
                        <Trans>仅看推荐</Trans>
                      ) : (
                        <Trans>显示全部语音模型</Trans>
                      )}
                    </Button>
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

                {modelActionError && (
                  <Alert variant="destructive">
                    <AlertDescription>{modelActionError}</AlertDescription>
                  </Alert>
                )}

                {modelResources.loading && speechModels.length === 0 ? (
                  <div className="flex items-center gap-2 border-y border-border/60 py-6 text-sm text-muted-foreground">
                    <LoaderCircleIcon className="size-4 animate-spin" />
                    <Trans>正在读取模型目录…</Trans>
                  </div>
                ) : speechModels.length === 0 ? (
                  <p className="border-y border-border/60 py-6 text-sm text-muted-foreground">
                    <Trans>
                      当前构建未包含 VoxCPM 或 Qwen 条目，可点击「显示全部语音模型」或前往模型中心查看。
                    </Trans>
                  </p>
                ) : (
                  <ul className="divide-y divide-border/60 border-y border-border/60">
                    {speechModels.map((entry) => (
                      <SetupModelRow
                        key={modelId(entry)}
                        entry={entry}
                        metalSupported={preflight?.metalSupported ?? false}
                        busy={busyModelId === modelId(entry)}
                        onPrepare={setPreparingModel}
                        onStop={(target, action) =>
                          void stopModelPrepare(target, action)
                        }
                        onOpenEndpointSettings={() => goToStep(0)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )}

            {step === 2 && (
              <div className="space-y-8">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h2 className="text-lg font-semibold">
                      <Trans>LLM 与分析能力</Trans>
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      <Trans>
                        配置在线 LLM 用于角色识别与对白分析，并支持直接测试连通性；也可以跳过。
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
                  <h3 className="text-xs font-medium text-muted-foreground">
                    <Trans>在线 LLM 连接</Trans>
                  </h3>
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
                      onDelete={(connection) => llm.deleteConnection(connection)}
                    />
                  ) : null}
                </section>

                <section aria-label={t`本地分析模型`} className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xs font-medium text-muted-foreground">
                      <Trans>本地分析模型</Trans>
                    </h3>
                    <Badge variant="outline">
                      <Trans>本地文本分析即将支持</Trans>
                    </Badge>
                  </div>
                  {analysisModels.length > 0 && (
                    <ul className="divide-y divide-border/60 border-y border-border/60">
                      {analysisModels.map((entry) => (
                        <SetupModelRow
                          key={modelId(entry)}
                          entry={entry}
                          showCapability
                          busy={busyModelId === modelId(entry)}
                          onPrepare={setPreparingModel}
                          onStop={(target, action) =>
                            void stopModelPrepare(target, action)
                          }
                          onOpenEndpointSettings={() => goToStep(0)}
                        />
                      ))}
                    </ul>
                  )}
                  <p className="text-xs leading-5 text-muted-foreground">
                    <Trans>
                      已预留本地文本/角色分析模型下载位；后续版本将复用上面的 HF 镜像与缓存目录直接下载离线分析模型。
                    </Trans>
                  </p>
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
                      随时可以在「设置」或「模型中心」调整下载源、补齐模型或配置 LLM。现在可以导入第一本小说，或直接进入书架。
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
                    tone={allSpeechReadyCount > 0 ? "pass" : "warn"}
                    label={<Trans>语音合成模型</Trans>}
                    detail={
                      allSpeechReadyCount > 0
                        ? t`已就绪 ${allSpeechReadyCount} 个模型`
                        : t`已跳过，稍后可在模型中心下载`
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
                    onClick={() => {
                      captureAnalyticsEvent("setup_completed", {
                        speech_models_ready: allSpeechReadyCount,
                        llm_configured: llmCount > 0,
                        action: "import_first_book",
                      });
                      onComplete();
                      onImportFirstBook();
                    }}
                  >
                    <BookPlusIcon data-icon="inline-start" />
                    <Trans>导入第一本小说</Trans>
                  </Button>
                  <Button
                    size="lg"
                    variant="outline"
                    onClick={() => {
                      captureAnalyticsEvent("setup_completed", {
                        speech_models_ready: allSpeechReadyCount,
                        llm_configured: llmCount > 0,
                        action: "enter_library",
                      });
                      onComplete();
                    }}
                  >
                    <Trans>进入书架</Trans>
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
            disabled={step === 0}
            onClick={() => goToStep(Math.max(0, step - 1) as StepIndex)}
          >
            <Trans>上一步</Trans>
          </Button>
          {step < 3 ? (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="ghost"
                className="text-muted-foreground"
                onClick={() => {
                  captureAnalyticsEvent("setup_skipped", {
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
                onClick={() => void handleNext()}
              >
                <Trans>下一步</Trans>
              </Button>
            </div>
          ) : (
            <Button
              type="button"
              onClick={() => {
                captureAnalyticsEvent("setup_completed", {
                  speech_models_ready: allSpeechReadyCount,
                  llm_configured: llmCount > 0,
                  action: "finish",
                });
                onComplete();
              }}
            >
              <Trans>完成设置</Trans>
            </Button>
          )}
        </footer>
      </div>

      {preparingModel && (
        <ModelPreparationDialog
          model={preparingModel}
          onClose={() => setPreparingModel(null)}
          onStarted={() => setPreparingModel(null)}
        />
      )}
    </section>
  );
}
