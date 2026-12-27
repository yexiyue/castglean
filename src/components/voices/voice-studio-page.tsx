import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link, useSearch } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { AppState } from "@/components/app-state";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import { BrowserPreviewGuide } from "@/components/browser-preview-guide";
import {
  AiVoiceIcon,
  ArrowLeftIcon,
  AudioLinesIcon,
  CpuIcon,
  GpuCardIcon,
  RotateCcwIcon,
} from "@/components/icons";
import { PageShell } from "@/components/page-shell";
import { ListRefreshing, ListResults } from "@/components/resource-list";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useLlmConnections } from "@/hooks/use-llm-connections";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { InferenceDevice } from "@/lib/bindings";
import { setupDestinationVisible } from "@/lib/clone-destination";
import { useWorkspaceState } from "@/lib/desktop-session";
import { desktop } from "@/lib/local-projects";
import {
  ASR_MODEL_ID,
  designEngines,
  findModel,
  synthesisDeviceLabel,
  variantOf,
} from "@/lib/models";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { CloneFavorites } from "./clone-results";
import { DesignResources } from "./design-resources";
import { ReferenceRecordingForm } from "./reference-recording-form";
import { StudioJobs } from "./studio-jobs";
import { VoiceCandidate } from "./voice-candidate";

const designScope = "voice-studio-design";
const byteLength = (value: string) => new TextEncoder().encode(value).length;
const initialDraft = {
  method: "design",
  name: "",
  description: "",
  transcript: "",
  text: "你好，欢迎收听今天的故事。山风吹过松林，星光照亮归途。",
  engine: "",
  device: "" as InferenceDevice | "",
  seed: "",
};
const schema = z
  .object({
    method: z.string(),
    name: z.string(),
    description: z.string(),
    transcript: z.string(),
    text: z.string(),
    engine: z.string(),
    device: z.custom<InferenceDevice | "">(),
    seed: z.string(),
  })
  .superRefine((value, context) => {
    if (!value.name.trim() || byteLength(value.name) > 256)
      context.addIssue({ code: "custom", path: ["name"], message: "name" });
    if (
      value.method === "recording" &&
      (!value.transcript.trim() || byteLength(value.transcript) > 16384)
    )
      context.addIssue({
        code: "custom",
        path: ["transcript"],
        message: "transcript",
      });
    if (
      value.method === "recording" &&
      (!value.description.trim() || byteLength(value.description) > 16384)
    )
      context.addIssue({
        code: "custom",
        path: ["description"],
        message: "description",
      });
    if (
      value.method === "design" &&
      (!value.text.trim() ||
        value.text.includes("\0") ||
        [...value.text].length > 500)
    )
      context.addIssue({ code: "custom", path: ["text"], message: "text" });
  });

export function VoiceStudioPage() {
  const search = useSearch({ from: "/voices/new" });
  const [previous, setPrevious] = useWorkspaceState(
    "voice-studio",
    "method",
    "design",
  );
  const [method, setMethod] = useState(() =>
    search.entry === "setup" || search.entry === "project"
      ? "recording"
      : search.model
        ? "design"
        : previous,
  );
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (last.current === method || !desktop) return;
    captureAnalyticsEvent("voice_creation_method_selected", {
      method: method === "recording" ? "clone" : "design",
      entry: search.entry ?? (search.model ? "model_center" : "other"),
      trigger: last.current
        ? "user"
        : search.entry === "setup" || search.entry === "project" || search.model
          ? "deep_link"
          : "default",
    });
    if (search.entry === "setup" && method === "recording")
      setupDestinationVisible("create_voice");
    last.current = method;
  }, [method, search.entry, search.model]);
  return (
    <CreationForm
      key={method}
      method={method}
      onMethod={(next) => {
        setPrevious(next);
        setMethod(next);
      }}
    />
  );
}

function CreationForm({
  method,
  onMethod,
}: {
  method: string;
  onMethod: (method: string) => void;
}) {
  const { t, i18n } = useLingui();
  const formId = useId();
  const { entry, model: sourceModel } = useSearch({ from: "/voices/new" });
  const [origin] = useWorkspaceState<
    import("@/lib/clone-application").CloneOrigin | null
  >("voices", "clone-origin", null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const resetClip = useRef<null | (() => void)>(null);
  const [capturing, setCapturing] = useState(false);
  const studio = useVoiceStudio();
  const candidateLoadingLabel = t`正在读取音色候选…`;
  const modelResources = useModelResources("all");
  const engines = designEngines(modelResources.entries);
  const candidateReadFailed = studio.loadError && !studio.hasSnapshot;
  const designCatalogStatus =
    modelResources.loading && !modelResources.hasSnapshot
      ? t`正在读取音色设计引擎…`
      : modelResources.error
        ? t`模型目录读取失败`
        : null;
  const designCandidates = studio.candidates.filter(
    (candidate) => !studio.originForCandidate(candidate.id),
  );
  const operations = useStudioOperations();
  if (method === "recording" && operations.latestReferenceId) {
    const newest = designCandidates.findIndex(
      (c) => c.id === operations.latestReferenceId,
    );
    if (newest > 0)
      designCandidates.unshift(...designCandidates.splice(newest, 1));
  }

  const asrModel = findModel(modelResources.entries, ASR_MODEL_ID);
  const asrReady = asrModel != null && variantOf(asrModel.resource) === "Ready";
  const asrKnown = modelResources.hasSnapshot;
  const genderModel = findModel(
    modelResources.entries,
    "voice-analysis/speaker-gender",
  );
  const ageModel = findModel(
    modelResources.entries,
    "voice-analysis/speaker-age",
  );
  const hasVoiceClassifier =
    (genderModel != null && variantOf(genderModel.resource) === "Ready") ||
    (ageModel != null && variantOf(ageModel.resource) === "Ready");
  const missingVoiceClassifier =
    genderModel && variantOf(genderModel.resource) !== "Ready"
      ? genderModel
      : ageModel && variantOf(ageModel.resource) !== "Ready"
        ? ageModel
        : null;
  const llmConnections = useLlmConnections(studio.desktop);
  const llmReady = llmConnections.snapshot?.defaultModel != null;
  const [savedDraft, setDraft] = useWorkspaceState(
    "voice-studio",
    `creation-draft:${method}`,
    { ...initialDraft, method },
  );
  const form = useForm<z.infer<typeof schema>>({
    defaultValues: savedDraft,
    resolver: zodResolver(schema),
  });
  const draft = form.watch();
  const engine = draft.engine
    ? engines.find((entry) => entry.id === draft.engine)
    : (engines.find((entry) => entry.devices.length > 0) ?? engines[0]);
  const maxBytes = Math.min(16384, engine?.description_max_bytes ?? 16384);
  const maxChars = engine?.description_max_chars;
  const descriptionBytes = byteLength(draft.description);
  const descriptionChars = [...draft.description].length;
  // One Unicode scalar takes at most four UTF-8 bytes. Only surface a second
  // constraint when it can actually prevent this description from submitting.
  const showBytes =
    maxChars == null ||
    (maxChars * 4 > maxBytes && descriptionBytes >= maxBytes * 0.8);
  const device = draft.device
    ? engine?.devices.find((entry) => entry === draft.device)
    : engine?.devices[0];
  const update = (key: keyof typeof draft, value: string) => {
    form.setValue(key, value, { shouldDirty: true });
    form.clearErrors(key);
    setDraft((old) => ({ ...old, [key]: value }));
    const current = form.getValues();
    operations.setDraftDirty(
      `studio:creation:${method}`,
      (Object.keys(initialDraft) as Array<keyof typeof initialDraft>).some(
        (field) => field !== "method" && current[field] !== initialDraft[field],
      ),
    );
  };
  const validSeed =
    !draft.seed ||
    (/^\d+$/.test(draft.seed) && Number(draft.seed) <= 0xffffffff);
  const validate = () => {
    let first: "name" | "description" | "text" | "transcript" | undefined;
    const error = (
      field: "name" | "description" | "text" | "transcript",
      message: string,
    ) => {
      form.setError(field, { message });
      first ??= field;
    };
    if (draft.method === "design" && engine) {
      if (
        !draft.description.trim() ||
        descriptionBytes > maxBytes ||
        (maxChars != null && descriptionChars > maxChars) ||
        (engine.forbid_parentheses && /[()（）]/.test(draft.description))
      )
        error("description", t`请输入符合引擎限制的声音描述。`);
      if ([...draft.text].length > Math.min(500, engine.text_max_chars))
        error("text", t`请输入符合长度限制且不含空字符的朗读文本。`);
    }
    if (first) form.setFocus(first);
    return !first && validSeed;
  };
  const fieldError = (message?: string) => {
    if (message === "name") return t`请输入名称，最多 256 字节。`;
    if (message === "description") return t`请输入声音描述，最多 16384 字节。`;
    if (message === "transcript") return t`请输入准确转写，最多 16384 字节。`;
    if (message === "text")
      return t`请输入符合长度限制且不含空字符的朗读文本。`;
    return message;
  };
  const nameField = (
    <Field data-invalid={!!form.formState.errors.name}>
      <FieldLabel htmlFor={`${formId}-1`}>
        <Trans comment="正式入库时显示的音色名称">音色名称</Trans>
      </FieldLabel>
      <Input
        id={`${formId}-1`}
        placeholder={
          method === "recording"
            ? t`选择录音后自动命名，可修改`
            : t`例如，山间说书人`
        }
        ref={form.register("name").ref}
        aria-invalid={!!form.formState.errors.name}
        aria-describedby={
          form.formState.errors.name ? `${formId}-name-error` : undefined
        }
        value={draft.name}
        onChange={(e) => update("name", e.target.value)}
      />
      <FieldError id={`${formId}-name-error`}>
        {fieldError(form.formState.errors.name?.message)}
      </FieldError>
    </Field>
  );
  return (
    <PageShell
      active="voices"
      fill="scroll"
      title={t({ comment: "独立音色制作页标题", message: "创建音色" })}
      navigation={
        <div className="flex items-center gap-3">
          <Link
            to="/voices"
            className="inline-flex items-center gap-1 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ArrowLeftIcon aria-hidden="true" className="size-4" />
            <Trans>音色中心</Trans>
          </Link>
          <span aria-hidden="true" className="text-muted-foreground">
            /
          </span>
          <span className="text-sm font-medium">
            <Trans>创建音色</Trans>
          </span>
        </div>
      }
      description={t({
        message: "从声音描述或参考录音开始，试听满意后再加入音色库。",
      })}
    >
      {!studio.desktop ? (
        <div className="w-full px-5 py-12 pb-32">
          <BrowserPreviewGuide
            summary={
              <Trans>
                音色创建需要读取参考录音、加载本机模型并保存结果，请在桌面应用中使用。
              </Trans>
            }
          />
        </div>
      ) : (
        <div className="size-full px-5 lg:overflow-hidden">
          <div className="mx-auto grid w-full max-w-6xl lg:h-full lg:min-h-0 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:grid-rows-[minmax(0,1fr)]">
            <section className="flex min-w-0 flex-col gap-5 py-5 lg:-ml-1 lg:min-h-0 lg:overflow-y-auto lg:pr-8 lg:pl-1 xl:pr-12">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Tabs
                  value={draft.method}
                  onValueChange={(value) => onMethod(String(value))}
                >
                  <TabsList
                    variant="line"
                    aria-label={t({
                      message: "创建方式",
                      comment: "选择文字描述或已有录音创建音色",
                    })}
                  >
                    <TabsTrigger value="design" disabled={capturing}>
                      <Trans comment="从描述生成参考音色的方法">文字设计</Trans>
                    </TabsTrigger>
                    <TabsTrigger value="recording">
                      <Trans>音色克隆</Trans>
                    </TabsTrigger>
                  </TabsList>
                </Tabs>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        className="text-muted-foreground"
                        aria-label={t`重置创建草稿`}
                        disabled={
                          capturing ||
                          (method === "recording" && !!operations.reference)
                        }
                        onClick={() => {
                          resetClip.current?.();
                          form.reset({ ...initialDraft, method });
                          setDraft({ ...initialDraft, method });
                          operations.setDraftDirty(
                            `studio:creation:${method}`,
                            false,
                          );
                        }}
                      />
                    }
                  >
                    <RotateCcwIcon aria-hidden="true" />
                  </TooltipTrigger>
                  <TooltipContent>
                    <Trans>重置创建草稿</Trans>
                  </TooltipContent>
                </Tooltip>
              </div>
              {draft.method === "design" ? (
                <>
                  <div className="grid gap-4 sm:grid-cols-2">
                    {nameField}
                    <Field>
                      <FieldLabel htmlFor={`${formId}-engine`}>
                        <Trans comment="独立音色生成器选择">设计引擎</Trans>
                      </FieldLabel>
                      <Controller
                        control={form.control}
                        name="engine"
                        render={({ field }) => (
                          <NativeSelect
                            className="w-full min-w-0"
                            id={`${formId}-engine`}
                            ref={field.ref}
                            onBlur={field.onBlur}
                            value={engine?.id ?? ""}
                            disabled={!!designCatalogStatus}
                            onChange={(e) => {
                              update("engine", e.target.value);
                              update("device", "");
                            }}
                          >
                            {!engine && (
                              <option value="" disabled>
                                {designCatalogStatus ??
                                  (draft.engine
                                    ? t`已选引擎不可用`
                                    : t`暂无可用引擎`)}
                              </option>
                            )}
                            {engines.map((e) => (
                              <option key={e.id} value={e.id}>
                                {e.name}
                              </option>
                            ))}
                          </NativeSelect>
                        )}
                      />
                    </Field>
                  </div>
                  <Field data-invalid={!!form.formState.errors.description}>
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                      <FieldLabel htmlFor={`${formId}-2`}>
                        <Trans comment="描述想设计的声音特征">声音描述</Trans>
                      </FieldLabel>
                      {engine && (
                        <FieldDescription
                          className="text-xs tabular-nums"
                          id={`${formId}-description-help`}
                        >
                          {maxChars != null && (
                            <span>
                              {descriptionChars} / {maxChars}
                            </span>
                          )}
                          {showBytes && (
                            <span
                              className={maxChars != null ? "ml-2" : undefined}
                            >
                              <Trans>
                                {descriptionBytes} / {maxBytes} 字节
                              </Trans>
                            </span>
                          )}{" "}
                          {engine.forbid_parentheses && (
                            <Trans>不能包含括号。</Trans>
                          )}
                        </FieldDescription>
                      )}
                    </div>
                    <Textarea
                      id={`${formId}-2`}
                      className="min-h-24 bg-card p-3 leading-relaxed"
                      placeholder={t`例如，声音温暖低沉，语速舒缓，像在讲睡前故事。`}
                      ref={form.register("description").ref}
                      aria-invalid={!!form.formState.errors.description}
                      aria-describedby={
                        [
                          engine && `${formId}-description-help`,
                          form.formState.errors.description &&
                            `${formId}-description-error`,
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      value={draft.description}
                      onChange={(e) => update("description", e.target.value)}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      {[
                        t`温暖柔和`,
                        t`低沉浑厚`,
                        t`清亮通透`,
                        t`沉稳克制`,
                        t`轻快活泼`,
                        t`语速舒缓`,
                      ].map((trait) => (
                        <Button
                          key={trait}
                          type="button"
                          variant="outline"
                          className="rounded-md text-muted-foreground shadow-none hover:text-foreground"
                          size="xs"
                          disabled={draft.description.includes(trait)}
                          onClick={() => {
                            const separator =
                              !draft.description ||
                              /[\s，。！？、,.!?]$/u.test(draft.description)
                                ? ""
                                : i18n.locale.startsWith("zh")
                                  ? "，"
                                  : ", ";
                            update(
                              "description",
                              draft.description + separator + trait,
                            );
                            form.setFocus("description");
                          }}
                        >
                          {trait}
                        </Button>
                      ))}
                    </div>
                    <FieldError id={`${formId}-description-error`}>
                      {form.formState.errors.description?.message}
                    </FieldError>
                  </Field>
                  <Field data-invalid={!!form.formState.errors.text}>
                    <div className="flex items-baseline justify-between gap-2">
                      <FieldLabel htmlFor={`${formId}-3`}>
                        <Trans comment="设计结果实际朗读的文字">朗读文本</Trans>
                      </FieldLabel>
                      {engine && (
                        <FieldDescription
                          className="text-right text-xs tabular-nums"
                          id={`${formId}-text-help`}
                        >
                          {[...draft.text].length} /{" "}
                          {Math.min(engine.text_max_chars, 500)}
                        </FieldDescription>
                      )}
                    </div>
                    <Textarea
                      id={`${formId}-3`}
                      className="min-h-20 bg-card p-3 leading-relaxed"
                      ref={form.register("text").ref}
                      aria-invalid={!!form.formState.errors.text}
                      aria-describedby={
                        [
                          engine && `${formId}-text-help`,
                          form.formState.errors.text && `${formId}-text-error`,
                        ]
                          .filter(Boolean)
                          .join(" ") || undefined
                      }
                      value={draft.text}
                      onChange={(e) => update("text", e.target.value)}
                    />
                    <FieldError id={`${formId}-text-error`}>
                      {fieldError(form.formState.errors.text?.message)}
                    </FieldError>
                  </Field>
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <AuxiliaryDialog
                      title={
                        <>
                          {" "}
                          <Trans comment="音色制作中较少调整的设备与随机种子">
                            高级选项
                          </Trans>{" "}
                        </>
                      }
                    >
                      <div className="grid gap-4 sm:grid-cols-2">
                        <Field>
                          <FieldTitle
                            id={`${formId}-device-label`}
                            className="leading-snug"
                          >
                            <Trans comment="音色设计推理的计算设备">
                              计算设备
                            </Trans>
                          </FieldTitle>
                          <Controller
                            control={form.control}
                            name="device"
                            render={() => (
                              <SegmentedControl
                                id={`${formId}-device`}
                                aria-labelledby={`${formId}-device-label`}
                                value={device ?? ""}
                                disabled={
                                  !!designCatalogStatus ||
                                  !engine?.devices.length
                                }
                                invalid={
                                  !!draft.device &&
                                  !device &&
                                  !!engine?.devices.length
                                }
                                emptyLabel={
                                  designCatalogStatus ??
                                  (draft.device
                                    ? t`已选设备不可用`
                                    : t`暂无可用设备`)
                                }
                                options={(engine?.devices ?? []).map(
                                  (item) => ({
                                    value: item,
                                    label: synthesisDeviceLabel(item),
                                    icon:
                                      item === "Cpu" ? (
                                        <CpuIcon />
                                      ) : (
                                        <GpuCardIcon />
                                      ),
                                  }),
                                )}
                                onValueChange={(next) =>
                                  update("device", next as InferenceDevice)
                                }
                              />
                            )}
                          />
                        </Field>
                        <Field data-invalid={!validSeed}>
                          <FieldLabel htmlFor={`${formId}-4`}>
                            <Trans comment="可选的音色生成随机种子">
                              随机种子（可选）
                            </Trans>
                          </FieldLabel>
                          <Input
                            id={`${formId}-4`}
                            ref={form.register("seed").ref}
                            value={draft.seed}
                            inputMode="numeric"
                            onChange={(e) => update("seed", e.target.value)}
                            aria-invalid={!validSeed}
                            aria-describedby={
                              !validSeed ? `${formId}-seed-error` : undefined
                            }
                          />
                          <FieldError id={`${formId}-seed-error`}>
                            {!validSeed && (
                              <Trans>
                                随机种子请输入 0 到 4294967295 之间的整数。
                              </Trans>
                            )}
                          </FieldError>
                        </Field>
                      </div>
                    </AuxiliaryDialog>
                    {!validSeed && (
                      <p role="alert" className="mt-2 text-sm text-destructive">
                        <Trans>
                          随机种子请输入 0 到 4294967295 之间的整数。
                        </Trans>
                      </p>
                    )}
                    <Button
                      className="w-fit"
                      size="sm"
                      disabled={
                        !studio.desktop ||
                        studio.pending ||
                        studio.loading ||
                        studio.loadError ||
                        !!designCatalogStatus ||
                        !engine?.ready ||
                        !device ||
                        !validSeed
                      }
                      onClick={() =>
                        void form.handleSubmit(() => {
                          if (engine && device && validate())
                            void studio.start(
                              {
                                kind: "design",
                                engine: engine.id,
                                device,
                                name: draft.name,
                                description: draft.description,
                                text: draft.text,
                                seed: draft.seed ? Number(draft.seed) : null,
                              },
                              null,
                              designScope,
                            );
                        })()
                      }
                    >
                      <AiVoiceIcon aria-hidden="true" />
                      <Trans comment="生成待确认候选，不直接入库">
                        生成音色候选
                      </Trans>
                    </Button>
                  </div>
                  {!designCatalogStatus && !engine && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {draft.engine ? (
                        <Trans>已选引擎不可用，请重新选择或等待其恢复。</Trans>
                      ) : (
                        <Trans>暂无可用引擎，无法生成音色候选。</Trans>
                      )}
                    </p>
                  )}
                  {engine && !device && (
                    <p role="status" className="text-sm text-muted-foreground">
                      {draft.device ? (
                        <Trans>
                          已选设备不可用，请在高级选项中重新选择或等待其恢复。
                        </Trans>
                      ) : (
                        <Trans>此引擎没有可用设备。</Trans>
                      )}
                    </p>
                  )}
                  {(!engine?.ready || modelResources.error) && (
                    <DesignResources query={engine?.name ?? ""} embedded />
                  )}
                </>
              ) : (
                <ReferenceRecordingForm
                  onCreated={() => {
                    resultsHeading.current?.focus({ preventScroll: true });
                    resultsHeading.current?.scrollIntoView({ block: "start" });
                  }}
                  nameField={nameField}
                  suggestedName={() => {
                    const names = new Set(
                      studio.candidates.map((c) => c.voice.name),
                    );
                    const base = t`我的声音`;
                    let name = base;
                    for (let i = 2; names.has(name); i++) name = `${base} ${i}`;
                    return name;
                  }}
                  resetClip={resetClip}
                  onCapturing={setCapturing}
                  formId={formId}
                  form={form}
                  draft={draft}
                  update={update}
                  fieldError={fieldError}
                  desktop={studio.desktop}
                  studioPending={studio.pending}
                  operations={operations}
                  asrReady={asrReady}
                  asrKnown={asrKnown}
                  asrModel={asrModel}
                  llmReady={llmReady}
                  hasVoiceClassifier={hasVoiceClassifier}
                  voiceAnalysisModel={missingVoiceClassifier}
                  analysisModelsKnown={modelResources.hasSnapshot}
                  onRefreshModels={() => void modelResources.refresh()}
                  stagedAudio={operations.stagedReference}
                  onStagedAudioChange={(next) =>
                    operations.setStagedReference(next)
                  }
                />
              )}
            </section>
            <section className="flex min-w-0 flex-col gap-5 border-t py-5 lg:-mr-1 lg:min-h-0 lg:overflow-y-auto lg:border-t-0 lg:border-l lg:pr-1 lg:pl-8 xl:pl-10">
              <div className="flex min-h-8 items-center gap-2">
                <h2
                  ref={resultsHeading}
                  tabIndex={-1}
                  className="scroll-mt-5 text-sm font-semibold focus-visible:outline-ring"
                >
                  {method === "recording" ? (
                    <Trans>试听与保存</Trans>
                  ) : (
                    <Trans comment="尚未正式保存的声音">音色候选</Trans>
                  )}
                </h2>
                {!studio.loading &&
                  !candidateReadFailed &&
                  designCandidates.length > 0 && (
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {designCandidates.length}
                    </span>
                  )}
                {studio.refreshing && (
                  <ListRefreshing label={candidateLoadingLabel} />
                )}
              </div>
              <CloneFavorites enabled={desktop && method === "recording"}>
                {entry === "project" && origin && (
                  <Link
                    className="text-sm underline underline-offset-4"
                    to="/project/$id"
                    params={{ id: origin.projectId }}
                    search={{ section: "characters" }}
                  >
                    <Trans>返回「{origin.label}」，不更改声音</Trans>
                  </Link>
                )}
                <StudioJobs studio={studio} scope={designScope} />
                <ListResults
                  scroll={false}
                  className="min-h-auto gap-4"
                  loadingLabel={
                    studio.loading ? candidateLoadingLabel : undefined
                  }
                >
                  {studio.loadError && studio.hasSnapshot && (
                    <div role="alert">
                      <Trans>无法读取声音工作室状态</Trans>{" "}
                      <Button variant="outline" onClick={studio.retryLoad}>
                        <Trans>重试读取</Trans>
                      </Button>
                    </div>
                  )}
                  {studio.loading ? (
                    <article className="rounded-xl border">
                      <div className="space-y-3 p-4">
                        <div className="flex flex-wrap justify-between gap-2">
                          <Skeleton className="h-5 w-24" />
                          <Skeleton className="h-3 w-16" />
                        </div>
                        <Skeleton className="h-4 w-3/4" />
                        <Skeleton className="h-8 w-24" />
                      </div>
                      <div className="border-t px-4 py-3">
                        <Skeleton className="h-8 w-20" />
                      </div>
                    </article>
                  ) : candidateReadFailed ? (
                    <AppState
                      kind="error"
                      title={<Trans>无法读取声音工作室状态</Trans>}
                      actions={
                        <Button variant="outline" onClick={studio.retryLoad}>
                          <Trans comment="重新读取音色候选">重试读取</Trans>
                        </Button>
                      }
                    />
                  ) : !designCandidates.length ? (
                    <AppState
                      className="min-h-40 lg:min-h-64 [&_[data-slot=empty-description]]:max-w-64"
                      icon={
                        draft.method === "design" ? AiVoiceIcon : AudioLinesIcon
                      }
                      title={
                        draft.method === "design" ? (
                          <Trans>还没有候选音色</Trans>
                        ) : operations.stagedReference ? (
                          <Trans>请核对录音与转写</Trans>
                        ) : (
                          <Trans>等待参考录音</Trans>
                        )
                      }
                      description={
                        draft.method === "design" ? (
                          <Trans>
                            生成后可试听对比。退出前请保存喜欢的音色。
                          </Trans>
                        ) : operations.stagedReference ? (
                          <Trans>
                            确认后可用新句子试听，也可以直接保存到音色库。
                          </Trans>
                        ) : (
                          <Trans>
                            录制或导入声音，核对文字后即可试听或保存。
                          </Trans>
                        )
                      }
                    />
                  ) : (
                    designCandidates.map((candidate) => (
                      <VoiceCandidate
                        entry={
                          entry ?? (sourceModel ? "model_center" : "other")
                        }
                        key={candidate.id}
                        candidate={candidate}
                        studio={studio}
                      />
                    ))
                  )}
                </ListResults>
              </CloneFavorites>
            </section>
          </div>
        </div>
      )}
    </PageShell>
  );
}
