import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { InlineModelPrompt } from "@/components/models/inline-model-prompt";
import { ModelSelect } from "@/components/models/model-select";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Separator } from "@/components/ui/separator";
import { StatusIndicator } from "@/components/ui/status-indicator";
import type { ModelResources } from "@/hooks/use-model-resources";
import { useSpeechPreference } from "@/hooks/use-speech-preference";
import { commands } from "@/lib/bindings";
import { transcriptionModels, variantOf } from "@/lib/models";

export function TranscriptionSettings({ models }: { models: ModelResources }) {
  const { qwen, senseVoice, recommended } = transcriptionModels(models.entries);
  if (!recommended) return null;
  if (qwen?.resource === "Ready" && senseVoice?.resource === "Ready") {
    return (
      <TranscriptionPreferenceField
        qwen={qwen.name}
        senseVoice={senseVoice.name}
      />
    );
  }
  const ready = recommended.resource === "Ready";
  return (
    <>
      <Separator />
      <Field className="gap-2" data-slot="transcription-models">
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm font-medium">
          <span>
            <Trans>语音转写模型</Trans>
          </span>
          {ready && (
            <span className="flex flex-wrap items-center gap-2">
              {recommended.name}
              <StatusIndicator tone="success">
                <Trans>已下载</Trans>
              </StatusIndicator>
            </span>
          )}
        </div>
        <FieldDescription className="text-xs leading-5">
          {ready ? (
            <Trans>导入音频和听声克隆时使用此模型。</Trans>
          ) : (
            <Trans>准备任一模型即可自动生成逐字稿，也可以手动填写。</Trans>
          )}
        </FieldDescription>
        {[senseVoice, qwen].map(
          (entry) =>
            entry &&
            (!ready || variantOf(entry.resource) !== "Missing") && (
              <InlineModelPrompt
                key={entry.model}
                entry={entry}
                onReady={() => void models.refresh()}
              />
            ),
        )}
      </Field>
    </>
  );
}

function TranscriptionPreferenceField({
  qwen,
  senseVoice,
}: {
  qwen: string;
  senseVoice: string;
}) {
  const { t } = useLingui();
  const id = useId();
  const { preference, saving, error, read, save } = useSpeechPreference(
    commands.transcriptionPreference,
  );
  const label = t`语音转写模型`;
  const options = [
    { value: "qwen", label: qwen, detail: t`准确性优先` },
    { value: "sense_voice", label: senseVoice, detail: t`轻量快速` },
  ] as const;

  return (
    <>
      <Separator />
      <Field className="gap-2" data-invalid={!!error || undefined}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLabel htmlFor={id} className="text-sm font-medium">
            {label}
          </FieldLabel>
          <ModelSelect
            id={id}
            aria-label={label}
            aria-invalid={!!error || undefined}
            aria-describedby={error ? `${id}-desc ${id}-error` : `${id}-desc`}
            options={options}
            value={preference}
            placeholder={t`尚未读取`}
            disabled={!preference || saving}
            onChange={(value) => void save(value)}
          />
        </div>
        <FieldDescription id={`${id}-desc`} className="text-xs leading-5">
          <Trans>用于导入音频和听声克隆。切换模型不会改动已有逐字稿。</Trans>
        </FieldDescription>
        {error && (
          <div
            id={`${id}-error`}
            role="alert"
            className="flex flex-wrap items-center gap-2 text-xs text-destructive"
          >
            {error === "read" ? (
              <>
                <Trans>语音转写模型偏好读取失败。</Trans>
                <Button size="sm" variant="outline" onClick={() => void read()}>
                  <Trans>重试读取</Trans>
                </Button>
              </>
            ) : (
              <Trans>语音转写模型偏好保存失败，请重试。</Trans>
            )}
          </div>
        )}
      </Field>
    </>
  );
}
