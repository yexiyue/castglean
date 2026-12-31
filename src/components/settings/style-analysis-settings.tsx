import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type { ModelResources } from "@/hooks/use-model-resources";
import { useStyleAnalysisMode } from "@/hooks/use-style-analysis-mode";
import { styleAnalysisChoice, styleAnalysisLabel } from "@/lib/narration-style";

export function StyleAnalysisSettings({ models }: { models: ModelResources }) {
  const { t, i18n } = useLingui();
  const styleModeId = useId();
  const styleDescriptionId = `${styleModeId}-desc`;
  const styleErrorId = `${styleModeId}-error`;
  const styleMode = useStyleAnalysisMode();
  const model = models.entries.find((entry) => entry.purpose === "emotion");
  const ready = model?.resource === "Ready";
  const known = models.hasSnapshot && !models.error;
  const selected =
    known && styleMode.mode ? styleAnalysisChoice(styleMode.mode, ready) : null;
  const choices = (
    ready ? (["local_only", "llm"] as const) : (["llm", "local_only"] as const)
  ).map((value) => ({
    value,
    label: i18n._(styleAnalysisLabel(value, ready)),
  }));

  return (
    <section data-slot="settings-style-analysis">
      <Field className="gap-2" data-invalid={!!styleMode.error || undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLabel htmlFor={styleModeId} className="text-sm font-medium">
            <Trans>朗读语气分析方式</Trans>
          </FieldLabel>
          <Select
            items={choices}
            value={selected}
            disabled={!selected || styleMode.saving}
            onValueChange={(value) => {
              if (value && value !== selected) void styleMode.setMode(value);
            }}
          >
            <SelectTrigger
              id={styleModeId}
              size="sm"
              className="w-44 max-w-full"
              aria-invalid={!!styleMode.error || undefined}
              aria-describedby={
                styleMode.error
                  ? `${styleDescriptionId} ${styleErrorId}`
                  : styleDescriptionId
              }
            >
              <SelectValue placeholder={t`尚未读取`} />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {choices.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </div>
        <FieldDescription id={styleDescriptionId} className="text-xs leading-5">
          {!known ? (
            <Trans>仅影响新的多角色分析。</Trans>
          ) : ready ? (
            <Trans>
              仅影响新的多角色分析。支持自动语气的单音色旁白使用本地模型。
            </Trans>
          ) : selected === "local_only" ? (
            <Trans>
              本地模型就绪前，新的多角色分析不标注语气，单音色旁白保持原声。
            </Trans>
          ) : (
            <Trans>仅影响新的多角色分析。单音色旁白暂时保持原声。</Trans>
          )}
        </FieldDescription>
        {models.error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 text-xs"
          >
            <Trans>本地模型状态读取失败。</Trans>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void models.refresh()}
            >
              <Trans>重试读取</Trans>
            </Button>
          </div>
        ) : !known ? (
          <FieldDescription>
            <Trans>正在检查本地模型…</Trans>
          </FieldDescription>
        ) : !model ? (
          <FieldDescription>
            <Trans>当前版本没有可用的本地语气模型。</Trans>
          </FieldDescription>
        ) : ready ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>{model.name}</span>
            <StatusIndicator tone="success">
              <Trans>已下载</Trans>
            </StatusIndicator>
          </div>
        ) : (
          <InlineModelPrompt
            entry={model}
            onReady={() => void models.refresh()}
          />
        )}
        {model &&
          selected &&
          selected === styleAnalysisChoice("prefer_local", ready) && (
            <Label className="w-fit text-xs font-normal text-muted-foreground">
              <Checkbox
                checked={styleMode.mode === "prefer_local"}
                disabled={styleMode.saving}
                onCheckedChange={(checked) =>
                  void styleMode.setMode(checked ? "prefer_local" : selected)
                }
              />
              {ready ? (
                <Trans>本地模型不可用时改用 LLM</Trans>
              ) : (
                <Trans>本地模型就绪后自动切换到本地分析</Trans>
              )}
            </Label>
          )}
        {styleMode.error === "read" && (
          <div
            id={styleErrorId}
            role="alert"
            className="flex flex-wrap items-center gap-2 text-xs"
          >
            <span className="text-destructive">
              <Trans>朗读语气分析方式读取失败。</Trans>
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void styleMode.refresh()}
            >
              <Trans>重试读取</Trans>
            </Button>
          </div>
        )}
        {styleMode.error === "save" && (
          <p
            id={styleErrorId}
            role="alert"
            className="text-xs text-destructive"
          >
            <Trans>朗读语气分析方式保存失败，请重试。</Trans>
          </p>
        )}
      </Field>
    </section>
  );
}
