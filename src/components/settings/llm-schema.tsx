import { Trans, useLingui } from "@lingui/react/macro";
import type * as React from "react";
import { z } from "zod";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import type {
  AdvertisedReasoning,
  ListedModel,
  LlmConnection,
  LlmModel,
  LlmProtocol,
  ModelReasoning,
  ReasoningSetting,
} from "@/lib/bindings";
import { reasoningChoices, useReasoningLabels } from "@/lib/reasoning";
import type { LlmProviderPreset } from "./llm-provider-presets";

export const MAX_CONNECTION_MODELS = 256;

export const protocolLabels: Record<LlmProtocol, string> = {
  openai: "OpenAI Compatible",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

export function validText(value: string, limit: number) {
  return (
    !!value.trim() &&
    [...value].length <= limit &&
    ![...value].some((character) => {
      const code = character.codePointAt(0) ?? 0;
      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}

export const manualModelSchema = z
  .object({
    modelId: z.string().refine((value) => validText(value.trim(), 256)),
    modelName: z.string(),
  })
  .refine(
    (value) => validText(value.modelName.trim() || value.modelId.trim(), 120),
    { path: ["modelName"] },
  );

export const optionalCapacity = z
  .string()
  .refine(
    (value) =>
      value === "" ||
      (/^[0-9]+$/.test(value) &&
        Number(value) >= 1 &&
        Number(value) <= 4294967295),
  );

export const modelSchema = z.object({
  id: z.string(),
  modelId: z.string(),
  name: z.string(),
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
  advertisedReasoning: z.custom<AdvertisedReasoning>().nullish(),
});

export type ModelDraft = z.infer<typeof modelSchema>;

export function modelDraft(model: LlmModel): ModelDraft {
  return {
    ...model,
    contextWindow: model.contextWindow?.toString() ?? "",
    maxOutputTokens: model.maxOutputTokens?.toString() ?? "",
  };
}

export function modelValue(model: ModelDraft): LlmModel {
  return {
    ...model,
    contextWindow:
      model.contextWindow === "" ? null : Number(model.contextWindow),
    maxOutputTokens:
      model.maxOutputTokens === "" ? null : Number(model.maxOutputTokens),
  };
}

export const connectionSchema = z.object({
  name: z.string().refine((value) => validText(value, 120)),
  protocol: z.enum(["openai", "anthropic", "gemini"]),
  endpoint: z.string().refine((value) => {
    try {
      const url = new URL(value);
      return (
        ["http:", "https:"].includes(url.protocol) &&
        !!url.hostname &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }),
  models: z.array(modelSchema).max(MAX_CONNECTION_MODELS),
  removeKey: z.boolean(),
});

export type ConnectionDraft = z.infer<typeof connectionSchema>;
export type AutoAddedModels = { added: number; omitted: number };
export type ListSource = "button" | "refresh" | "automatic" | "save";
export type AutomaticModels = ReadonlyMap<string, ModelDraft> | null;
export type PresetDraft = {
  values: ConnectionDraft;
  dirty: boolean;
  key: string;
  advancedOpen: boolean;
  reasoningChanged: boolean;
  attempted: boolean;
  automaticModels: AutomaticModels;
  remote: ListedModel[] | null;
  autoAdded: AutoAddedModels | null;
  listError: string | null;
};

export function connectionDefaults(
  connection: LlmConnection | null,
  preset?: LlmProviderPreset | null,
  name = "",
): ConnectionDraft {
  return {
    name: connection?.name ?? name,
    protocol: connection?.protocol ?? preset?.protocol ?? "openai",
    endpoint: connection?.endpoint ?? preset?.endpoint ?? "",
    models: (connection?.models ?? []).map(modelDraft),
    removeKey: false,
  };
}

/** The host supplies the allowlist; the browser does not infer capabilities from model names. */
export function ReasoningSelect({
  id,
  model,
  protocol,
  catalog,
  disabled,
  onChange,
  onBlur,
  inputRef,
}: {
  id: string;
  model: Pick<LlmModel, "modelId" | "advertisedReasoning" | "reasoning">;
  protocol: LlmProtocol;
  catalog: ModelReasoning[];
  disabled: boolean;
  onChange: (setting: ReasoningSetting) => void;
  onBlur?: () => void;
  inputRef?: React.Ref<HTMLSelectElement>;
}) {
  const { t } = useLingui();
  const labels = useReasoningLabels();
  const choices = reasoningChoices(
    catalog,
    protocol,
    model.modelId,
    model.advertisedReasoning,
  );
  const minimumLabel = choices.length ? labels[choices[0]] : "";
  return (
    <Field>
      <FieldLabel htmlFor={id}>
        <Trans comment="模型生成回答时的推理强度设置">思考强度</Trans>
      </FieldLabel>
      <NativeSelect
        id={id}
        ref={inputRef}
        onBlur={onBlur}
        value={model.reasoning ?? "lowest"}
        disabled={disabled || choices.length === 0}
        onChange={(event) => {
          const value = event.target.value as ReasoningSetting;
          if (
            value === "lowest" ||
            value === "provider_default" ||
            choices.includes(value)
          )
            onChange(value);
        }}
      >
        <option value="lowest">
          {choices.length
            ? t({
                comment:
                  "自动选用当前模型最低支持的思考档位；minimumLabel 是本地化档位名称",
                message: `自动（最低：${minimumLabel}）`,
              })
            : t`服务商默认（无已知可调档位）`}
        </option>
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {labels[choice]}
          </option>
        ))}
        {choices.length ? (
          <option value="provider_default">{t`服务商默认`}</option>
        ) : null}
      </NativeSelect>
      <FieldDescription>
        {choices.length ? (
          <Trans>保存后用于新任务。可选档位来自模型能力信息。</Trans>
        ) : (
          <Trans>未确认可调思考能力，不发送思考参数。</Trans>
        )}
      </FieldDescription>
    </Field>
  );
}
