import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { SectionTag } from "@/components/detail-properties";
import { Disclosure } from "@/components/disclosure";
import {
  AudioLinesIcon,
  CpuIcon,
  GpuCardIcon,
  InfoIcon,
  LoaderCircleIcon,
  PlayIcon,
  RotateCcwIcon,
} from "@/components/icons";
import { Button, buttonVariants } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { useCloneRecommendation } from "@/hooks/use-clone-recommendation";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { InferenceDevice, VoiceSelection } from "@/lib/bindings";
import { cloneModelCode, type PreviewTextKind } from "@/lib/clone-analytics";
import { useWorkspaceState } from "@/lib/desktop-session";
import { modelId, synthesisDeviceLabel } from "@/lib/models";
import { referenceLimit, supportsReference } from "@/lib/reference-duration";
import { auditionIdentity } from "@/lib/studio-operations";
import {
  isStyleCompatible,
  type StyleValidationError,
  validateStyleInput,
} from "@/lib/style-spec";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { cn } from "@/lib/utils";
import { StudioJobs } from "./studio-jobs";
import { StyleInstructionField } from "./style-instruction-field";

const schema = z.object({
  comparison: z.string(),
  model: z.string(),
  device: z.string(),
  style: z.string(),
  text: z
    .string()
    .refine((text) => !!text.trim(), "required")
    .refine((text) => [...text].length <= 500, "length")
    .refine((text) => !text.includes("\0"), "nul"),
});
type Draft = z.infer<typeof schema>;
type Props = {
  studio: VoiceStudio;
  voice: VoiceSelection;
  duration?: number | null;
  fixedModel?: string;
  referenceText?: string;
  collapseSettings?: boolean;
  context?: ReactNode;
  onSubmitted?: () => void;
  /**
   * - `dialog`: 独立试听弹窗（如预置音色），自带滚动正文与底部操作栏。
   * - `panel`: 独立非模态右侧检查器（如预置音色），自带滚动正文与吸底操作栏。
   * - `section`: 多分区详情页中的子区（如我的音色），带统一分区标签与原始录音区分。
   * - `embedded`: 嵌入候选卡片内的试听配置，由外层承载试听结果列表。
   */
  layout?: "dialog" | "panel" | "section" | "embedded";
};

export function AuditionPanel(props: Props) {
  const identity = auditionIdentity(props.voice, props.fixedModel);
  return <AuditionForm key={identity} {...props} identity={identity} />;
}

function AuditionForm({
  studio,
  voice,
  duration,
  fixedModel,
  referenceText,
  collapseSettings = false,
  context,
  onSubmitted,
  identity,
  layout = "embedded",
}: Props & { identity: string }) {
  const formId = useId();
  const { t } = useLingui();
  const operations = useStudioOperations();
  const pendingOperation =
    operations.entries.get(identity) ??
    (referenceText
      ? [...operations.entries.values()].find((op) => op.scope === identity)
      : undefined);
  const busy =
    studio.pending ||
    !!pendingOperation ||
    (voice.kind === "candidate" && operations.candidates.has(voice.id));
  const seen = useRef(operations.completion);
  useEffect(() => {
    if (seen.current !== operations.completion) {
      seen.current = operations.completion;
      void studio.refresh().catch(() => {});
    }
  }, [operations.completion, studio.refresh]);
  const [baseline] = useWorkspaceState<Draft>(
    "voices",
    `auditionBaseline:${identity}`,
    {
      comparison: "",
      model: "",
      device: "",
      style: "",
      text: t({
        message: "你好，欢迎收听今天的故事。山风吹过松林，星光照亮归途。",
      }),
    },
  );
  const [draft, setDraft] = useWorkspaceState<Draft>(
    "voices",
    `audition:${identity}`,
    baseline,
  );
  const form = useForm<Draft>({
    resolver: zodResolver(schema),
    defaultValues: draft,
    mode: "onSubmit",
    reValidateMode: "onChange",
  });
  const values = form.watch();
  const explicitModel = fixedModel || values.model;
  const resources = useCloneRecommendation(
    studio.desktop && !explicitModel ? duration : null,
  );
  const models = resources.entries.filter((entry) =>
    fixedModel
      ? modelId(entry) === fixedModel
      : entry.capabilities.reference_cloning,
  );
  const model = models.find(
    (entry) =>
      modelId(entry) === (explicitModel || resources.recommended) &&
      (explicitModel ||
        (entry.resource === "Ready" && entry.available_devices.length > 0)),
  );
  const device = values.device
    ? model?.available_devices.find((entry) => entry === values.device)
    : model?.available_devices[0];
  const showDevice =
    (!fixedModel && !!model) ||
    (model?.available_devices.length ?? 0) > 1 ||
    (!!values.device && !device && !!model?.available_devices.length);
  const compatible = (route: (typeof models)[number]) =>
    duration == null || supportsReference(route, duration);
  const limit = model && referenceLimit(model);
  const alternatives = referenceText
    ? models.filter(
        (item) =>
          item !== model &&
          item.resource === "Ready" &&
          item.available_devices.length > 0 &&
          compatible(item),
      )
    : [];
  const comparison = alternatives.find(
    (item) => modelId(item) === values.comparison,
  );
  const incompatible = !!model && !!referenceText && !compatible(model);
  const blocked =
    incompatible ||
    (!!values.comparison && !comparison) ||
    !studio.desktop ||
    busy ||
    resources.loading ||
    !!resources.error ||
    !model ||
    model.resource !== "Ready" ||
    !device;
  const count = [...values.text].length;
  const dirty = (Object.keys(baseline) as Array<keyof Draft>).some(
    (field) => values[field] !== baseline[field],
  );
  const textError = form.formState.errors.text?.message;
  const styleValidation: StyleValidationError | null = model?.capabilities.style
    ? validateStyleInput(model.style_spec, values.style)
    : null;
  const styleError =
    form.formState.errors.style ||
    (styleValidation && values.style.trim() ? styleValidation : null)
      ? styleValidation
      : null;
  function update(key: keyof Draft, value: string) {
    form.setValue(key, value, {
      shouldDirty: true,
      shouldValidate: key === "text" && form.formState.isSubmitted,
    });
    const next = form.getValues();
    operations.setDraftDirty(
      identity,
      (Object.keys(baseline) as Array<keyof Draft>).some(
        (field) => next[field] !== baseline[field],
      ),
    );
    setDraft((previous) => ({ ...previous, [key]: value }));
  }
  function resetDraft() {
    form.reset(baseline);
    setDraft(baseline);
    operations.setDraftDirty(identity, false);
  }
  const scripts: [string, string, PreviewTextKind][] = [
    [t`原文复述`, referenceText ?? "", "same"],
    [
      t`小说旁白`,
      t`雨停了，远处的山渐渐清晰起来。她收起伞，推开那扇熟悉的木门。`,
      "narration",
    ],
    [
      t`人物对白`,
      t`你来了？正好，快帮我看看，这封信是不是寄错地方了？`,
      "dialogue",
    ],
    [t`情绪表达`, t`我以为再也找不到你了！还好，你终于回来了。`, "emotion"],
  ];
  const submit = form.handleSubmit(async (input) => {
    if (blocked || !model || !device) return;
    if (!comparison && model.capabilities.style) {
      const invalid = validateStyleInput(model.style_spec, input.style);
      if (invalid) {
        form.setError(
          "style",
          { message: invalid.code },
          { shouldFocus: true },
        );
        return;
      }
    }
    const kind =
      scripts.find(([, text]) => text === input.text)?.[2] ?? "custom";
    const submitModel = (entry: typeof model, target: InferenceDevice) =>
      operations.start(
        entry === model ? identity : JSON.stringify([identity, modelId(entry)]),
        {
          kind: "audition",
          backend: entry.backend,
          model: entry.model,
          device: target,
          voice,
          text: input.text,
          style:
            !comparison && entry.capabilities.style && input.style.trim()
              ? input.style
              : null,
        },
        null,
        identity,
        referenceText ? { kind } : undefined,
      );
    // Each queued job has a separate receipt. Neither job depends on the other's response.
    const pending = [submitModel(model, device as InferenceDevice)];
    if (comparison)
      pending.push(
        submitModel(
          comparison,
          comparison.available_devices[0] as InferenceDevice,
        ),
      );
    if ((await Promise.all(pending)).some(Boolean)) onSubmitted?.();
  });
  const options = (
    <>
      {!fixedModel ? (
        <FieldGroup
          layout={layout === "embedded" ? undefined : "responsive-pair"}
        >
          <Field>
            <FieldLabel htmlFor={`${formId}-model`}>
              <Trans>模型</Trans>
            </FieldLabel>
            <Controller
              control={form.control}
              name="model"
              render={({ field }) => (
                <NativeSelect
                  id={`${formId}-model`}
                  className="w-full"
                  disabled={
                    resources.loading ||
                    !!resources.error ||
                    !models.length ||
                    busy
                  }
                  value={model ? modelId(model) : ""}
                  onBlur={field.onBlur}
                  ref={field.ref}
                  onChange={(event) => {
                    const nextId = event.target.value;
                    const nextModel = models.find(
                      (entry) => modelId(entry) === nextId,
                    );
                    if (
                      referenceText &&
                      model &&
                      nextModel &&
                      model !== nextModel
                    ) {
                      if (voice.kind === "candidate")
                        operations.previews.changed(voice.id);
                      captureAnalyticsEvent("voice_clone_model_changed", {
                        from_model: cloneModelCode(model),
                        to_model: cloneModelCode(nextModel),
                      });
                    }
                    update("comparison", "");
                    update("model", nextId);
                    update("device", "");
                    if (
                      !nextModel?.capabilities.style ||
                      !isStyleCompatible(nextModel.style_spec, values.style)
                    ) {
                      update("style", "");
                    }
                    form.clearErrors("style");
                  }}
                >
                  <option value="" disabled>
                    {values.model ? t`已选模型不可用` : t`请选择模型`}
                  </option>
                  {models.map((entry) => (
                    <option key={modelId(entry)} value={modelId(entry)}>
                      {entry.name}
                    </option>
                  ))}
                </NativeSelect>
              )}
            />
          </Field>
          {showDevice && (
            <Field>
              <FieldTitle
                id={`${formId}-device-label`}
                className="leading-snug"
              >
                <Trans>计算设备</Trans>
              </FieldTitle>
              <Controller
                control={form.control}
                name="device"
                render={() => (
                  <SegmentedControl
                    id={`${formId}-device`}
                    aria-labelledby={`${formId}-device-label`}
                    disabled={
                      !model?.available_devices.length ||
                      busy ||
                      resources.loading ||
                      !!resources.error
                    }
                    invalid={
                      !!values.device &&
                      !device &&
                      !!model?.available_devices.length
                    }
                    value={device ?? ""}
                    emptyLabel={
                      values.device ? t`已选设备不可用` : t`暂无可用设备`
                    }
                    options={(model?.available_devices ?? []).map((entry) => ({
                      value: entry,
                      label: synthesisDeviceLabel(entry),
                      icon: entry === "Cpu" ? <CpuIcon /> : <GpuCardIcon />,
                    }))}
                    onValueChange={(next) => {
                      if (!values.model && model)
                        update("model", modelId(model));
                      update("device", next);
                    }}
                  />
                )}
              />
            </Field>
          )}
        </FieldGroup>
      ) : null}
      {!comparison && model?.capabilities.style && (
        <Controller
          control={form.control}
          name="style"
          render={({ field }) => (
            <StyleInstructionField
              inputRef={field.ref}
              id={`${formId}-style`}
              spec={model.style_spec}
              value={field.value}
              disabled={busy}
              layout={layout}
              error={styleError}
              onChange={(next) => {
                update("style", next);
                const invalid = validateStyleInput(model.style_spec, next);
                if (!invalid) form.clearErrors("style");
                else if (form.formState.isSubmitted)
                  form.setError("style", { message: invalid.code });
              }}
            />
          )}
        />
      )}
      {fixedModel && showDevice && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <FieldTitle id={`${formId}-device-label`} muted>
            <Trans>计算设备</Trans>
          </FieldTitle>
          <Controller
            control={form.control}
            name="device"
            render={() => (
              <SegmentedControl
                id={`${formId}-device`}
                size="sm"
                aria-labelledby={`${formId}-device-label`}
                disabled={
                  !model?.available_devices.length ||
                  busy ||
                  resources.loading ||
                  !!resources.error
                }
                invalid={
                  !!values.device &&
                  !device &&
                  !!model?.available_devices.length
                }
                value={device ?? ""}
                emptyLabel={values.device ? t`已选设备不可用` : t`暂无可用设备`}
                options={(model?.available_devices ?? []).map((entry) => ({
                  value: entry,
                  label: synthesisDeviceLabel(entry),
                  icon: entry === "Cpu" ? <CpuIcon /> : <GpuCardIcon />,
                }))}
                onValueChange={(next) => update("device", next)}
              />
            )}
          />
        </div>
      )}
      {referenceText &&
        (values.comparison ||
          (alternatives.length > 0 &&
            model?.resource === "Ready" &&
            !incompatible)) && (
          <Field>
            <FieldLabel htmlFor={`${formId}-compare`}>
              <Trans>同稿对比</Trans>
            </FieldLabel>
            <NativeSelect
              id={`${formId}-compare`}
              className="w-full"
              disabled={busy}
              value={values.comparison}
              onChange={(e) => update("comparison", e.target.value)}
            >
              <option value="">{t`仅使用上方模型`}</option>
              {values.comparison && !comparison && (
                <option
                  value={values.comparison}
                  disabled
                >{t`对比模型不可用，请重新选择`}</option>
              )}
              {alternatives.map((item) => (
                <option key={modelId(item)} value={modelId(item)}>
                  {item.name} ·{" "}
                  {synthesisDeviceLabel(item.available_devices[0])}
                </option>
              ))}
            </NativeSelect>
            {comparison && (
              <p className="text-xs text-muted-foreground">
                <Trans>两款模型将依次朗读同一段文字，均使用默认风格。</Trans>
              </p>
            )}
          </Field>
        )}
    </>
  );
  const fields = (
    <>
      {layout === "section" && (
        <SectionTag icon={AudioLinesIcon}>
          <Trans comment="用所选模型合成新文字，与原始参考区分">模型试听</Trans>
        </SectionTag>
      )}
      {pendingOperation?.recovering && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>试听请求待确认，关闭此面板后可在页面顶部恢复。</Trans>
        </p>
      )}
      <Field data-invalid={!!textError}>
        <div className="flex items-baseline justify-between gap-3">
          <FieldLabel htmlFor={`${formId}-text`}>
            <Trans>试听文本</Trans>
          </FieldLabel>
          <span
            id={`${formId}-count`}
            className={cn(
              "text-xs tabular-nums",
              count > 500
                ? "font-medium text-destructive"
                : "text-muted-foreground",
            )}
          >
            <Trans>{count} / 500 字符</Trans>
          </span>
        </div>
        {referenceText && (
          <div className="flex flex-wrap gap-1">
            {scripts.map(([title, text]) => (
              <Button
                key={title}
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || [...text].length > 500}
                onClick={() => update("text", text)}
              >
                {title}
              </Button>
            ))}
          </div>
        )}
        <Controller
          control={form.control}
          name="text"
          render={({ field }) => (
            <Textarea
              {...field}
              id={`${formId}-text`}
              className="max-h-48 min-h-24 resize-none leading-relaxed"
              disabled={busy}
              aria-invalid={!!textError}
              aria-describedby={`${formId}-count${textError ? ` ${formId}-text-error` : ""}`}
              onChange={(event) => update("text", event.target.value)}
              onKeyDown={(event) => {
                if (
                  (event.metaKey || event.ctrlKey) &&
                  event.key === "Enter" &&
                  !event.nativeEvent.isComposing &&
                  !blocked
                ) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
          )}
        />
        {textError && (
          <FieldError id={`${formId}-text-error`}>
            {textError === "required" ? (
              <Trans>请填写试听文本。</Trans>
            ) : textError === "nul" ? (
              <Trans>试听文本不能包含空字符。</Trans>
            ) : (
              <Trans>试听文本不能超过 500 字符。</Trans>
            )}
          </FieldError>
        )}
      </Field>
      {collapseSettings ? (
        <Disclosure
          title={
            <>
              <Trans>模型与试听设置</Trans>
              {!comparison && (values.comparison || styleError) && (
                <span className="text-destructive group-aria-expanded:hidden">
                  {values.comparison
                    ? t`对比模型不可用，请重新选择`
                    : t`请检查风格指令`}
                </span>
              )}
              {model && (
                <span className="ml-2 font-normal wrap-break-word">
                  {model.name}
                  {comparison && ` + ${comparison.name}`}
                </span>
              )}
            </>
          }
        >
          <div className="mt-3 flex flex-col gap-3">{options}</div>
        </Disclosure>
      ) : (
        options
      )}
      {incompatible && (
        <p role="alert" className="text-xs text-destructive">
          {model.backend === "qwen" ? (
            <Trans>
              Qwen 需要 1 至 15 秒的参考录音。请更换模型或裁剪后重新建立候选。
            </Trans>
          ) : (
            <Trans>
              当前模型需要 1 至 {limit}{" "}
              秒的参考录音。请更换模型或裁剪后重新建立候选。
            </Trans>
          )}
        </p>
      )}
      {!collapseSettings && voice.kind !== "preset" && (
        <p className="text-xs text-muted-foreground">
          <Trans>参考录音是否兼容，以所选模型实际校验和生成结果为准。</Trans>
        </p>
      )}
      {!studio.desktop && (
        <p className="text-xs text-muted-foreground">
          <Trans>浏览器预览不读取本机模型，请在桌面应用中生成试听。</Trans>
        </p>
      )}
      {resources.loading && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在读取模型目录…</Trans>
        </p>
      )}
      {!resources.loading && resources.pending && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>正在推荐试听模型…</Trans>
        </p>
      )}
      {(resources.error || resources.failed) && (
        <div role="alert" className="text-xs text-destructive">
          {resources.error ? (
            <Trans>模型目录读取失败。</Trans>
          ) : (
            <Trans>无法推荐试听模型，请手动选择。</Trans>
          )}{" "}
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={resources.retry}
          >
            {resources.error ? (
              <Trans>重试读取模型</Trans>
            ) : (
              <Trans>重试</Trans>
            )}
          </Button>
        </div>
      )}
      {!resources.loading &&
        !resources.pending &&
        !resources.error &&
        !resources.failed &&
        !model && (
          <p role="status" className="text-xs text-muted-foreground">
            {values.model && models.length > 0 ? (
              <Trans>已选模型不可用，请重新选择。</Trans>
            ) : !fixedModel && models.length ? (
              <Trans>暂无合适的默认模型，请手动选择。</Trans>
            ) : (
              <Trans>没有可用的试听模型，请选择或准备模型。</Trans>
            )}
          </p>
        )}
      {model && model.resource !== "Ready" && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5">
          <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <InfoIcon aria-hidden="true" className="size-3.5 shrink-0" />
            <span>
              <Trans>模型资源尚未就绪，准备完成后即可生成试听。</Trans>
            </span>
          </p>
          <Link
            to="/models"
            search={{ model: modelId(model) }}
            className={buttonVariants({ size: "sm", variant: "outline" })}
          >
            <Trans>前往准备模型资源</Trans>
          </Link>
        </div>
      )}
      {model?.resource === "Ready" && !device && (
        <p role="status" className="text-xs text-muted-foreground">
          {values.device && model.available_devices.length > 0 ? (
            <Trans>已选设备不可用，请重新选择。</Trans>
          ) : (
            <Trans>所选模型没有可用的试听设备。</Trans>
          )}
        </p>
      )}
    </>
  );
  const resetButton = dirty ? (
    <Button
      type="button"
      variant="ghost"
      className={cn(
        "text-muted-foreground hover:text-foreground",
        (layout === "dialog" || layout === "panel") && "sm:mr-auto",
      )}
      disabled={busy}
      onClick={resetDraft}
    >
      <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
      <Trans>重置试听配置</Trans>
    </Button>
  ) : null;
  const submitButton = (
    <Button
      type="submit"
      form={layout === "dialog" || layout === "panel" ? formId : undefined}
      disabled={blocked}
    >
      {busy ? (
        <LoaderCircleIcon
          aria-hidden="true"
          data-icon="inline-start"
          className="motion-safe:animate-spin"
        />
      ) : (
        <PlayIcon aria-hidden="true" data-icon="inline-start" />
      )}
      {comparison ? (
        <Trans>生成两条试听</Trans>
      ) : (
        <Trans comment="用当前声音和模型生成新试听">生成试听</Trans>
      )}
    </Button>
  );
  const jobs = (
    <StudioJobs
      studio={studio}
      scope={identity}
      models={resources.entries}
      candidateId={voice.kind === "candidate" ? voice.id : undefined}
      className={
        layout === "dialog" || layout === "panel"
          ? "border-t border-border pt-4"
          : "rounded-md bg-muted/35 px-3 py-2.5"
      }
    />
  );
  if (layout === "dialog" || layout === "panel") {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
          {context}
          <form
            id={formId}
            className="flex flex-col gap-4"
            onSubmit={(event) => void submit(event)}
            noValidate
          >
            {fields}
          </form>
          {jobs}
        </div>
        {layout === "dialog" ? (
          <DialogFooter>
            {resetButton}
            {submitButton}
          </DialogFooter>
        ) : (
          <div
            data-slot="panel-footer"
            className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3"
          >
            {resetButton}
            {submitButton}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => void submit(event)}
        noValidate
      >
        {fields}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {submitButton}
          {resetButton}
        </div>
      </form>
      {layout !== "embedded" && jobs}
    </div>
  );
}
