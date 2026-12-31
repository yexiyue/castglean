import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import { useId, useRef } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { AppState } from "@/components/app-state";
import { AuxiliaryDialog } from "@/components/auxiliary-dialog";
import {
  AiVoiceIcon,
  CpuIcon,
  GpuCardIcon,
  RotateCcwIcon,
} from "@/components/icons";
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
import { Textarea } from "@/components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import { useVoiceStudio } from "@/hooks/use-voice-studio";
import type { InferenceDevice } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import {
  designEngineLabel,
  designEngines,
  selectDesignEngine,
  synthesisDeviceLabel,
} from "@/lib/models";
import { DesignResources } from "./design-resources";
import { StudioJobs } from "./studio-jobs";
import { VoiceCandidate } from "./voice-candidate";
import { VoiceCreationColumns, VoiceCreationPage } from "./voice-creation-page";

const designScope = "voice-studio-design";
const byteLength = (value: string) => new TextEncoder().encode(value).length;
const initialDraft = {
  name: "",
  description: "",
  text: "你好，欢迎收听今天的故事。山风吹过松林，星光照亮归途。",
  engine: "",
  device: "" as InferenceDevice | "",
  seed: "",
};
const schema = z
  .object({
    name: z.string(),
    description: z.string(),
    text: z.string(),
    engine: z.string(),
    device: z.custom<InferenceDevice | "">(),
    seed: z.string(),
  })
  .superRefine((value, context) => {
    if (!value.name.trim() || byteLength(value.name) > 256)
      context.addIssue({ code: "custom", path: ["name"], message: "name" });
    if (
      !value.text.trim() ||
      value.text.includes("\0") ||
      [...value.text].length > 500
    )
      context.addIssue({ code: "custom", path: ["text"], message: "text" });
  });

export function VoiceDesignPage() {
  const { entry = "other", library } = useSearch({ from: "/voices/design" });
  return (
    <VoiceCreationPage method="design" entry={entry} library={library}>
      <DesignForm entry={entry} />
    </VoiceCreationPage>
  );
}

function DesignForm({ entry }: { entry: "library" | "other" }) {
  const studio = useVoiceStudio();
  const { t, i18n } = useLingui();
  const formId = useId();
  const resultsHeading = useRef<HTMLHeadingElement>(null);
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
  const designCandidates = studio.creationCandidates("designed");
  const operations = useStudioOperations();
  const [savedDraft, setDraft] = useWorkspaceState(
    "voice-studio",
    "creation-draft:design",
    initialDraft,
  );
  const form = useForm<z.infer<typeof schema>>({
    defaultValues: savedDraft,
    resolver: zodResolver(schema),
  });
  const draft = form.watch();
  const engine = selectDesignEngine(engines, draft.engine);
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
      "studio:creation:design",
      (Object.keys(initialDraft) as Array<keyof typeof initialDraft>).some(
        (field) => current[field] !== initialDraft[field],
      ),
    );
  };
  const validSeed =
    !draft.seed ||
    (/^\d+$/.test(draft.seed) && Number(draft.seed) <= 0xffffffff);
  const validate = () => {
    let first: "name" | "description" | "text" | undefined;
    const error = (field: "name" | "description" | "text", message: string) => {
      form.setError(field, { message });
      first ??= field;
    };
    if (engine) {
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
        placeholder={t`例如，山间说书人`}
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
    <VoiceCreationColumns
      editor={
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">
              <Trans>声音设定</Trans>
            </h2>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                    aria-label={t`重置创建草稿`}
                    onClick={() => {
                      form.reset(initialDraft);
                      setDraft(initialDraft);
                      operations.setDraftDirty("studio:creation:design", false);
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
                          (draft.engine ? t`已选引擎不可用` : t`暂无可用引擎`)}
                      </option>
                    )}
                    {engines.map((e) => (
                      <option
                        key={e.id}
                        value={e.id}
                        disabled={!e.devices.length}
                      >
                        {designEngineLabel(e, i18n)}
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
                    <span className={maxChars != null ? "ml-2" : undefined}>
                      <Trans>
                        {descriptionBytes} / {maxBytes} 字节
                      </Trans>
                    </span>
                  )}{" "}
                  {engine.forbid_parentheses && <Trans>不能包含括号。</Trans>}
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
                    <Trans comment="音色设计推理的计算设备">计算设备</Trans>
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
                          !!designCatalogStatus || !engine?.devices.length
                        }
                        invalid={
                          !!draft.device && !device && !!engine?.devices.length
                        }
                        emptyLabel={
                          designCatalogStatus ??
                          (draft.device ? t`已选设备不可用` : t`暂无可用设备`)
                        }
                        options={(engine?.devices ?? []).map((item) => ({
                          value: item,
                          label: synthesisDeviceLabel(item),
                          icon: item === "Cpu" ? <CpuIcon /> : <GpuCardIcon />,
                        }))}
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
                      <Trans>随机种子请输入 0 到 4294967295 之间的整数。</Trans>
                    )}
                  </FieldError>
                </Field>
              </div>
            </AuxiliaryDialog>
            {!validSeed && (
              <p role="alert" className="mt-2 text-sm text-destructive">
                <Trans>随机种子请输入 0 到 4294967295 之间的整数。</Trans>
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
              <Trans comment="生成待确认候选，不直接入库">生成音色候选</Trans>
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
      }
    >
      <div className="flex min-h-8 items-center gap-2">
        <h2
          ref={resultsHeading}
          tabIndex={-1}
          className="scroll-mt-5 text-sm font-semibold focus-visible:outline-ring"
        >
          <Trans comment="尚未正式保存的声音">音色候选</Trans>
        </h2>
        {!studio.loading &&
          !candidateReadFailed &&
          designCandidates.length > 0 && (
            <span className="text-sm text-muted-foreground tabular-nums">
              {designCandidates.length}
            </span>
          )}
        {studio.refreshing && <ListRefreshing label={candidateLoadingLabel} />}
      </div>
      <StudioJobs studio={studio} scope={designScope} />
      <ListResults
        scroll={false}
        className="min-h-auto gap-4"
        loadingLabel={studio.loading ? candidateLoadingLabel : undefined}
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
            icon={AiVoiceIcon}
            title={<Trans>还没有候选音色</Trans>}
            description={
              <Trans>生成后可试听对比。退出前请保存喜欢的音色。</Trans>
            }
          />
        ) : (
          designCandidates.map((candidate) => (
            <VoiceCandidate
              entry={entry}
              key={candidate.id}
              candidate={candidate}
              studio={studio}
            />
          ))
        )}
      </ListResults>
    </VoiceCreationColumns>
  );
}
