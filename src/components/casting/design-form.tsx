import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { CpuIcon, GpuCardIcon } from "@/components/icons";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { useModelResources } from "@/hooks/use-model-resources";
import { useStudioOperations } from "@/hooks/use-studio-operations";
import type { VoiceStudio } from "@/hooks/use-voice-studio";
import type { BindingTarget, DesignDraft } from "@/lib/bindings";
import { useWorkspaceState } from "@/lib/desktop-session";
import {
  designEngineLabel,
  designEngines,
  selectDesignEngine,
  synthesisDeviceLabel,
} from "@/lib/models";
import { AUDITION_TEXT } from "@/lib/voice-audition";

const bytes = (text: string) => new TextEncoder().encode(text).length;
const schema = z.object({
  name: z
    .string()
    .refine((value) => !!value.trim() && bytes(value) <= 256, "name"),
  description: z.string(),
  text: z
    .string()
    .refine(
      (value) =>
        !!value.trim() && !value.includes("\0") && [...value].length <= 500,
      "text",
    ),
  engine: z.string(),
  device: z.string(),
});
type Draft = z.infer<typeof schema>;

export type DesignFormProps = {
  projectId: string;
  target: BindingTarget;
  targetLabel: string;
  initial: DesignDraft;
  auditionText?: string | null;
  studio: VoiceStudio;
  onClose: () => void;
  scope?: string;
  disabled?: boolean;
  /** 提交后是否自动收起表单；角色详情内联工作区保持展开以便连续微调对比。 */
  closeOnSubmit?: boolean;
};

export function CharacterDesignForm({
  projectId,
  target,
  targetLabel,
  initial,
  auditionText,
  studio,
  onClose,
  scope,
  disabled,
  closeOnSubmit = true,
}: DesignFormProps) {
  const { t, i18n } = useLingui();
  const id = useId();
  const operations = useStudioOperations();
  const resources = useModelResources("all");
  const engines = designEngines(resources.entries);
  const findEngine = (id?: string | null) => selectDesignEngine(engines, id);
  const initialLimit = findEngine(initial.engine)?.text_max_chars ?? 500;
  const identity =
    scope ?? `character-design:${projectId}:${JSON.stringify(target)}`;
  const [baseline] = useWorkspaceState<Draft>(
    projectId,
    `${identity}:baseline`,
    {
      name: targetLabel,
      description: initial.prompt,
      text: Array.from(auditionText ?? AUDITION_TEXT)
        .slice(0, initialLimit)
        .join(""),
      engine: initial.engine ?? "",
      device: "",
    },
  );
  const [draft, setDraft] = useWorkspaceState<Draft>(
    projectId,
    identity,
    baseline,
  );
  const form = useForm<Draft>({
    defaultValues: draft,
    resolver: zodResolver(schema),
  });
  const values = form.watch();
  const engine = findEngine(values.engine);
  const device = values.device
    ? engine?.devices.find((entry) => entry === values.device)
    : engine?.devices[0];
  const update = (field: keyof Draft, value: string) => {
    form.setValue(field, value, {
      shouldDirty: true,
      shouldValidate: form.formState.isSubmitted,
    });
    form.clearErrors(field);
    setDraft((old) => ({ ...old, [field]: value }));
    const current = form.getValues();
    operations.setDraftDirty(
      identity,
      (Object.keys(baseline) as Array<keyof Draft>).some(
        (key) => current[key] !== baseline[key],
      ),
    );
  };
  const blocked =
    disabled ||
    !studio.desktop ||
    studio.pending ||
    studio.loading ||
    studio.loadError ||
    !!resources.error ||
    !engine?.ready ||
    !device;
  const submit = form.handleSubmit((input) => {
    if (blocked || !engine || !device) return;
    if (
      !input.description.trim() ||
      bytes(input.description) >
        Math.min(16384, engine.description_max_bytes) ||
      (engine.description_max_chars != null &&
        [...input.description].length > engine.description_max_chars) ||
      (engine.forbid_parentheses && /[()（）]/.test(input.description))
    ) {
      form.setError(
        "description",
        { message: "description" },
        { shouldFocus: true },
      );
      return;
    }
    if ([...input.text].length > engine.text_max_chars) {
      form.setError("text", { message: "text" }, { shouldFocus: true });
      return;
    }
    void studio.start(
      {
        kind: "design",
        engine: engine.id,
        device,
        name: input.name.trim(),
        description: input.description.trim(),
        text: input.text,
        seed: null,
      },
      { projectId, target },
      scope ?? JSON.stringify(["character-design", projectId, target]),
    );
    if (closeOnSubmit) onClose();
  });
  const fields = (
    <>
      <FieldGroup className={scope ? "gap-3" : "gap-4"}>
        <Field data-invalid={!!form.formState.errors.name}>
          <FieldLabel htmlFor={`${id}-name`}>
            <Trans>音色名称</Trans>
          </FieldLabel>
          <Input
            id={`${id}-name`}
            ref={form.register("name").ref}
            value={values.name}
            aria-invalid={!!form.formState.errors.name}
            aria-describedby={
              form.formState.errors.name ? `${id}-name-error` : undefined
            }
            onChange={(event) => update("name", event.target.value)}
          />
          <FieldError id={`${id}-name-error`}>
            {form.formState.errors.name && (
              <Trans>请输入名称，最多 256 字节。</Trans>
            )}
          </FieldError>
        </Field>
        <Field data-invalid={!!form.formState.errors.description}>
          <FieldLabel htmlFor={`${id}-description`}>
            <Trans>声音描述</Trans>
          </FieldLabel>
          <Textarea
            id={`${id}-description`}
            ref={form.register("description").ref}
            value={values.description}
            aria-invalid={!!form.formState.errors.description}
            aria-describedby={
              [
                engine && `${id}-description-help`,
                form.formState.errors.description && `${id}-description-error`,
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onChange={(event) => update("description", event.target.value)}
          />
          {engine && (
            <FieldDescription id={`${id}-description-help`}>
              <Trans>
                最多 {Math.min(16384, engine.description_max_bytes)} 字节。
              </Trans>{" "}
              {engine.description_max_chars != null && (
                <Trans>最多 {engine.description_max_chars} 个字符。</Trans>
              )}{" "}
              {engine.forbid_parentheses && <Trans>不能包含括号。</Trans>}
            </FieldDescription>
          )}
          <FieldError id={`${id}-description-error`}>
            {form.formState.errors.description && (
              <Trans>请输入符合引擎限制的声音描述。</Trans>
            )}
          </FieldError>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor={`${id}-engine`}>
              <Trans>设计引擎</Trans>
            </FieldLabel>
            <Controller
              control={form.control}
              name="engine"
              render={({ field }) => (
                <NativeSelect
                  id={`${id}-engine`}
                  ref={field.ref}
                  onBlur={field.onBlur}
                  value={engine?.id ?? ""}
                  onChange={(event) => {
                    update("engine", event.target.value);
                    update("device", "");
                  }}
                >
                  {!engine && (
                    <option value="" disabled>
                      {values.engine ? t`已选引擎不可用` : t`暂无可用引擎`}
                    </option>
                  )}
                  {engines.map((entry) => (
                    <option
                      key={entry.id}
                      value={entry.id}
                      disabled={!entry.devices.length}
                    >
                      {designEngineLabel(entry, i18n)}
                    </option>
                  ))}
                </NativeSelect>
              )}
            />
          </Field>
          <Field>
            <FieldTitle id={`${id}-device-label`} className="leading-snug">
              <Trans>计算设备</Trans>
            </FieldTitle>
            <Controller
              control={form.control}
              name="device"
              render={() => (
                <SegmentedControl
                  id={`${id}-device`}
                  aria-labelledby={`${id}-device-label`}
                  disabled={!engine?.devices.length}
                  invalid={
                    !!values.device && !device && !!engine?.devices.length
                  }
                  value={device ?? ""}
                  emptyLabel={
                    values.device ? t`已选设备不可用` : t`暂无可用设备`
                  }
                  options={(engine?.devices ?? []).map((item) => ({
                    value: item,
                    label: synthesisDeviceLabel(item),
                    icon: item === "Cpu" ? <CpuIcon /> : <GpuCardIcon />,
                  }))}
                  onValueChange={(next) => update("device", next)}
                />
              )}
            />
          </Field>
        </div>
        <Field data-invalid={!!form.formState.errors.text}>
          <FieldLabel htmlFor={`${id}-text`}>
            <Trans>试音文本</Trans>
          </FieldLabel>
          <Textarea
            id={`${id}-text`}
            ref={form.register("text").ref}
            value={values.text}
            aria-invalid={!!form.formState.errors.text}
            aria-describedby={
              form.formState.errors.text ? `${id}-text-error` : undefined
            }
            onChange={(event) => update("text", event.target.value)}
          />
          <FieldError id={`${id}-text-error`}>
            {form.formState.errors.text && (
              <Trans>请输入符合长度限制且不含空字符的朗读文本。</Trans>
            )}
          </FieldError>
        </Field>
      </FieldGroup>
      {resources.error ? (
        <div role="alert">
          <Trans>模型目录读取失败</Trans>{" "}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void resources.refresh()}
          >
            <Trans>重试读取</Trans>
          </Button>
        </div>
      ) : !resources.hasSnapshot && resources.loading ? (
        <p role="status">
          <Trans>正在读取音色设计引擎…</Trans>
        </p>
      ) : studio.loadError ? (
        <div role="alert" className="text-xs text-destructive">
          <Trans>无法读取声音工作室状态</Trans>{" "}
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={studio.retryLoad}
          >
            <Trans>重试读取</Trans>
          </Button>
        </div>
      ) : !engine ? (
        <p role="status" className="text-xs text-muted-foreground">
          {values.engine ? (
            <Trans>已选引擎不可用，请重新选择或等待其恢复。</Trans>
          ) : (
            <Trans>暂无可用引擎，无法生成音色候选。</Trans>
          )}
        </p>
      ) : !device ? (
        <p role="status" className="text-xs text-muted-foreground">
          {values.device ? (
            <Trans>已选设备不可用，请重新选择或等待其恢复。</Trans>
          ) : (
            <Trans>此引擎没有可用设备。</Trans>
          )}
        </p>
      ) : !engine.ready ? (
        <InlineModelPrompt
          entry={resources.entries.find(
            (entry) => entry.purpose === "design" && entry.model === engine.id,
          )}
          onReady={() => void resources.refresh()}
        />
      ) : null}
    </>
  );
  const resetDraft = () => {
    form.reset(baseline);
    setDraft(baseline);
    operations.setDraftDirty(identity, false);
  };
  return (
    <form
      aria-label={t`为「${targetLabel}」设计音色`}
      className="flex min-h-0 flex-col gap-3"
      onSubmit={(event) => void submit(event)}
      noValidate
    >
      {fields}
      {scope ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={blocked}>
            <Trans>生成音色候选</Trans>
          </Button>
          <Button type="button" variant="ghost" onClick={resetDraft}>
            <Trans>重置设计草稿</Trans>
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            <Trans>暂时关闭</Trans>
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <Button
            type="button"
            variant="ghost"
            className="sm:mr-auto"
            onClick={resetDraft}
          >
            <Trans>重置设计草稿</Trans>
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            <Trans>暂时关闭</Trans>
          </Button>
          <Button type="submit" disabled={blocked}>
            <Trans>生成音色候选</Trans>
          </Button>
        </div>
      )}
    </form>
  );
}
