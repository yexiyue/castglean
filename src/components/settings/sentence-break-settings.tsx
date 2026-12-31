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
import { variantOf } from "@/lib/models";

export function SentenceBreakSettings({ models }: { models: ModelResources }) {
  const { t } = useLingui();
  const id = useId();
  const entry = models.entries.find((entry) => entry.purpose === "prosody");
  const { preference, saving, error, read, save } = useSpeechPreference(
    commands.sentenceBreakMode,
  );
  const label = t`中文断句`;
  if (!entry) return null;
  const ready = entry.resource === "Ready";
  return (
    <>
      <Separator />
      <Field className="gap-2" data-slot="sentence-break-settings">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldLabel htmlFor={id} className="text-sm font-medium">
            {label}
          </FieldLabel>
          <ModelSelect
            id={id}
            size="sm"
            aria-invalid={!!error || undefined}
            aria-label={label}
            aria-describedby={`${id}-desc`}
            className="w-44 text-xs sm:w-44"
            disabled={!preference || saving}
            options={
              [
                { value: "wetts", label: t`WeTTS（推荐）` },
                { value: "rules", label: t`仅用规则` },
              ] as const
            }
            value={preference}
            placeholder={t`尚未读取`}
            onChange={(next) => void save(next)}
          />
        </div>
        <FieldDescription id={`${id}-desc`} className="text-xs leading-5">
          {preference === "rules" ? (
            <Trans>按标点和长度拆分中文长句。</Trans>
          ) : preference === "wetts" ? (
            ready ? (
              <Trans>
                书籍试听和章节生成时预测长句停顿，预测失败时使用规则。
              </Trans>
            ) : (
              <Trans>
                当前按规则断句。模型就绪后，书籍试听和章节生成会自动使用 WeTTS
                预测长句停顿。
              </Trans>
            )
          ) : (
            <Trans>用于书籍试听和章节生成。</Trans>
          )}
        </FieldDescription>
        {ready && preference === "wetts" && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {entry.name}
            <StatusIndicator tone="success">
              <Trans>已下载</Trans>
            </StatusIndicator>
          </div>
        )}
        {!ready &&
          (preference === "wetts" ||
            variantOf(entry.resource) !== "Missing") && (
            <InlineModelPrompt
              entry={entry}
              onReady={() => void models.refresh()}
            />
          )}
        {error && (
          <div
            role="alert"
            className="flex items-center gap-2 text-xs text-destructive"
          >
            {error === "read" ? (
              <>
                <Trans>断句设置读取失败。</Trans>
                <Button size="xs" variant="outline" onClick={() => void read()}>
                  <Trans>重试读取</Trans>
                </Button>
              </>
            ) : (
              <Trans>断句设置保存失败，请重试。</Trans>
            )}
          </div>
        )}
      </Field>
    </>
  );
}
