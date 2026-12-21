import { zodResolver } from "@hookform/resolvers/zod";
import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useRef, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  commands,
  type LlmConnection,
  type LlmModel,
  type LlmSnapshot,
  type ModelReasoning,
} from "@/lib/bindings";
import { llmErrorKey, llmErrors } from "@/lib/llm";
import { optionalCapacity, ReasoningSelect } from "./llm-schema";

const modelParamsSchema = z.object({
  contextWindow: optionalCapacity,
  maxOutputTokens: optionalCapacity,
  reasoning: z
    .enum([
      "lowest",
      "provider_default",
      "off",
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
    .optional(),
});

type ModelParamsDraft = z.infer<typeof modelParamsSchema>;

export function LlmModelParamsDialog({
  active,
  target,
  catalog,
  onClose,
  onSaved,
}: {
  active: boolean;
  target: { connection: LlmConnection; model: LlmModel } | null;
  catalog: ModelReasoning[];
  onClose: () => void;
  onSaved: (snapshot: LlmSnapshot) => void;
}) {
  const { t, i18n } = useLingui();
  const formId = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operationIdRef = useRef<string | null>(null);

  const form = useForm<ModelParamsDraft>({
    resolver: zodResolver(modelParamsSchema),
    defaultValues: {
      contextWindow: "",
      maxOutputTokens: "",
      reasoning: "lowest",
    },
  });

  useEffect(() => {
    if (!target) return;
    setError(null);
    setSaving(false);
    operationIdRef.current = null;
    form.reset({
      contextWindow: target.model.contextWindow?.toString() ?? "",
      maxOutputTokens: target.model.maxOutputTokens?.toString() ?? "",
      reasoning: target.model.reasoning ?? "lowest",
    });
  }, [target, form]);

  async function handleSave(values: ModelParamsDraft) {
    if (!target || saving) return;
    setSaving(true);
    setError(null);
    const operationId = operationIdRef.current ?? crypto.randomUUID();
    operationIdRef.current = operationId;
    try {
      const updatedModels = target.connection.models.map((entry) =>
        entry.id === target.model.id
          ? {
              ...entry,
              reasoning: values.reasoning,
              contextWindow:
                values.contextWindow === ""
                  ? null
                  : Number(values.contextWindow),
              maxOutputTokens:
                values.maxOutputTokens === ""
                  ? null
                  : Number(values.maxOutputTokens),
            }
          : entry,
      );
      const next = await commands.llmUpdateConnection(
        {
          id: target.connection.id,
          expectedRevision: target.connection.revision,
          name: target.connection.name,
          protocol: target.connection.protocol,
          endpoint: target.connection.endpoint,
          models: updatedModels,
          credential: { kind: "keep" },
        },
        operationId,
      );
      operationIdRef.current = null;
      onSaved(next);
      onClose();
    } catch (cause) {
      setError(i18n._(llmErrors[llmErrorKey(cause)]));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open={active && !!target}
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <Trans comment="配置单个模型推理与容量参数的弹窗标题">
              配置参数
            </Trans>
          </DialogTitle>
          {target ? (
            <DialogDescription className="wrap-anywhere">
              {target.model.name}
              {target.model.modelId !== target.model.name
                ? ` · ${target.model.modelId}`
                : ""}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        {target ? (
          <form
            noValidate
            className="space-y-4"
            onSubmit={form.handleSubmit((values) => void handleSave(values))}
          >
            {error ? (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <Controller
              control={form.control}
              name="reasoning"
              render={({ field }) => (
                <ReasoningSelect
                  id={`${formId}-reasoning`}
                  model={{
                    ...target.model,
                    reasoning: field.value,
                  }}
                  protocol={target.connection.protocol}
                  catalog={catalog}
                  disabled={saving}
                  onChange={field.onChange}
                  onBlur={field.onBlur}
                  inputRef={field.ref}
                />
              )}
            />
            <Field data-invalid={!!form.formState.errors.contextWindow}>
              <FieldLabel htmlFor={`${formId}-context`}>
                <Trans>上下文窗口（tokens，可选）</Trans>
              </FieldLabel>
              <Input
                type="text"
                inputMode="numeric"
                id={`${formId}-context`}
                disabled={saving}
                placeholder={t`未知`}
                {...form.register("contextWindow")}
                aria-invalid={!!form.formState.errors.contextWindow}
                aria-describedby={
                  form.formState.errors.contextWindow
                    ? `${formId}-context-error`
                    : undefined
                }
              />
              {form.formState.errors.contextWindow && (
                <FieldError id={`${formId}-context-error`}>
                  <Trans>请输入 1 至 4294967295 的整数，或留空。</Trans>
                </FieldError>
              )}
            </Field>
            <Field data-invalid={!!form.formState.errors.maxOutputTokens}>
              <FieldLabel htmlFor={`${formId}-output`}>
                <Trans>输出上限（tokens，可选）</Trans>
              </FieldLabel>
              <Input
                type="text"
                inputMode="numeric"
                id={`${formId}-output`}
                disabled={saving}
                placeholder={t`服务商默认`}
                {...form.register("maxOutputTokens")}
                aria-invalid={!!form.formState.errors.maxOutputTokens}
                aria-describedby={
                  form.formState.errors.maxOutputTokens
                    ? `${formId}-output-error`
                    : undefined
                }
              />
              {form.formState.errors.maxOutputTokens && (
                <FieldError id={`${formId}-output-error`}>
                  <Trans>请输入 1 至 4294967295 的整数，或留空。</Trans>
                </FieldError>
              )}
            </Field>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={saving}
                onClick={onClose}
              >
                <Trans comment="取消配置模型参数">取消</Trans>
              </Button>
              <Button type="submit" disabled={saving}>
                <Trans comment="保存单个模型的参数配置">保存</Trans>
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
