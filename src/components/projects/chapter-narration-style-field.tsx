import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  type ChapterNarrationStyles,
  styleRangeKey,
} from "@/hooks/use-chapter-narration-styles";
import { useModelResources } from "@/hooks/use-model-resources";
import type {
  ByteRange,
  ChapterAudioModel,
  NarrationCue,
} from "@/lib/bindings";
import {
  formatAutoNarrationStyleOption,
  formatNarrationCue,
  formatNarrationStyleNotice,
  NARRATION_STYLE_CHOICES,
  type NarrationStyleChoice,
  narrationStyleLabels,
  narrationStyleSupport,
} from "@/lib/narration-style";

interface Props {
  range: ByteRange;
  narrationStyles: ChapterNarrationStyles;
  analyzedCue?: NarrationCue | null;
  useAnalysis: boolean;
  model?: Pick<ChapterAudioModel, "backend" | "model"> | null;
}

export function ChapterNarrationStyleField({
  range: styleTargetRange,
  narrationStyles,
  analyzedCue,
  useAnalysis,
  model,
}: Props) {
  const { i18n, t } = useLingui();
  const styleSelectId = useId();
  const styleFeedbackId = useId();
  const { entries } = useModelResources();
  const explicitStyle = narrationStyles.get(styleTargetRange);
  const currentStyle = explicitStyle ?? "auto";
  const automaticCue = useAnalysis ? analyzedCue : null;
  const hasDirection =
    explicitStyle !== null || (!!automaticCue && automaticCue !== "plain");
  const support = narrationStyleSupport(entries, model);
  const notice =
    narrationStyles.notice?.rangeKey === styleRangeKey(styleTargetRange)
      ? narrationStyles.notice
      : null;
  const styleStatusMessage =
    formatNarrationStyleNotice(notice, i18n, support, hasDirection) ??
    (useAnalysis && !analyzedCue && !explicitStyle
      ? t`未标注，按默认语气朗读。`
      : null);
  const styleDescribedBy =
    narrationStyles.error || styleStatusMessage ? styleFeedbackId : undefined;
  const analysisLabel =
    !useAnalysis && analyzedCue && formatNarrationCue(analyzedCue, i18n);

  return (
    <Field
      data-invalid={narrationStyles.error || undefined}
      className="gap-1.5"
    >
      <div className="flex items-center justify-between gap-3">
        <FieldLabel
          htmlFor={styleSelectId}
          className="shrink-0 text-xs font-normal text-muted-foreground"
        >
          <Trans>朗读语气</Trans>
        </FieldLabel>
        <NativeSelect
          id={styleSelectId}
          size="sm"
          className="w-36"
          value={currentStyle}
          disabled={narrationStyles.saving}
          aria-invalid={narrationStyles.error || undefined}
          aria-describedby={styleDescribedBy}
          onChange={(event) => {
            const next = event.target.value as NarrationStyleChoice;
            void narrationStyles.set(
              styleTargetRange,
              next === "auto" ? null : next,
            );
          }}
        >
          {NARRATION_STYLE_CHOICES.map((choice) => (
            <NativeSelectOption key={choice} value={choice}>
              {choice === "auto"
                ? formatAutoNarrationStyleOption(automaticCue, i18n)
                : i18n._(narrationStyleLabels[choice])}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {analysisLabel && (
        <p className="text-xs text-muted-foreground">
          <Trans>多角色分析语气为“{analysisLabel}”。</Trans>
        </p>
      )}
      {narrationStyles.error && (
        <p
          id={styleFeedbackId}
          role="alert"
          className="text-xs text-destructive"
        >
          <Trans>朗读语气保存失败，请重试。</Trans>
        </p>
      )}
      {!narrationStyles.error && styleStatusMessage && (
        <p
          id={styleFeedbackId}
          role="status"
          className="text-xs text-muted-foreground"
        >
          {styleStatusMessage}
        </p>
      )}
    </Field>
  );
}
