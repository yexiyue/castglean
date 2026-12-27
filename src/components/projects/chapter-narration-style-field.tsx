import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import {
  useReferenceSet,
  versionName,
} from "@/components/voices/reference-versions-state";
import {
  type ChapterNarrationStyles,
  styleRangeKey,
} from "@/hooks/use-chapter-narration-styles";
import { useChapterVoiceBindings } from "@/hooks/use-chapter-voice-bindings";
import { useModelResources } from "@/hooks/use-model-resources";
import type {
  ByteRange,
  ChapterAudioModel,
  FrozenVersions,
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
  libraryId?: string;
  narratorProject?: string;
  versions?: FrozenVersions | null;
  model?: Pick<ChapterAudioModel, "backend" | "model"> | null;
}

export function ChapterNarrationStyleField(props: Props) {
  if (props.libraryId && props.narratorProject)
    return <NarratorStyle project={props.narratorProject} field={props} />;
  return <StyleField field={props} versions={props.versions} />;
}

function NarratorStyle({ project, field }: { project: string; field: Props }) {
  const { bindings, reading, failed } = useChapterVoiceBindings(project);
  const narrator = bindings.find(
    (b) =>
      b.target.kind === "narrator" &&
      b.validity === "valid" &&
      b.voice?.kind === "library" &&
      b.voice.id === field.libraryId,
  );
  return (
    <StyleField
      field={field}
      versions={!reading && !failed ? narrator?.cloneRoute?.versions : null}
    />
  );
}

function ReferenceSelection({
  id,
  versions,
  cue,
}: {
  id: string;
  versions: FrozenVersions;
  cue?: NarrationCue | null;
}) {
  const { data } = useReferenceSet(id);
  const mapped = versions.mappings.find((m) => m.cue === cue);
  const selected = mapped?.version ?? versions.default_version;
  if (!data) return null;
  const label = versionName(data, selected);
  return (
    <p
      className="text-xs wrap-anywhere text-muted-foreground"
      data-testid="chapter-reference-selection"
    >
      {!data.versions.some((row) => row.id === selected && row.available) ? (
        <Trans>指定的参考录音不可用，请在工程角色中重新确认。</Trans>
      ) : mapped ? (
        <Trans>新制作使用情绪版本「{label}」。</Trans>
      ) : (
        <Trans>新制作使用绑定的默认版本「{label}」。</Trans>
      )}
    </p>
  );
}

function StyleField({
  field,
  versions,
}: {
  field: Props;
  versions?: FrozenVersions | null;
}) {
  const {
    range: styleTargetRange,
    narrationStyles,
    analyzedCue,
    libraryId,
    narratorProject,
    model,
  } = field;
  const mapped = !!(libraryId && versions?.mappings.length);
  const useAnalysis = field.useAnalysis || (!narratorProject && mapped);
  const { i18n, t } = useLingui();
  const styleSelectId = useId();
  const styleFeedbackId = useId();
  const { entries } = useModelResources();
  const explicitStyle = narrationStyles.get(styleTargetRange);
  const currentStyle = explicitStyle ?? "auto";
  const automaticCue = useAnalysis ? analyzedCue : null;
  const hasDirection =
    explicitStyle !== null || (!!automaticCue && automaticCue !== "plain");
  const support = mapped || narrationStyleSupport(entries, model);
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
      {mapped && libraryId && versions && (
        <ReferenceSelection
          key={libraryId}
          id={libraryId}
          versions={versions}
          cue={explicitStyle ?? automaticCue}
        />
      )}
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
