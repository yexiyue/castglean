import { useId } from "react";
import { Trans, useLingui } from "@lingui/react/macro";
import { CandidateReview } from "@/components/analysis/candidate-review";
import { GroupAttributionDialog } from "@/components/analysis/group-attribution-dialog";
import { SegmentInspector } from "@/components/analysis/segment-inspector";
import { AppState } from "@/components/app-state";
import { ScanTextIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import {
  type ChapterNarrationStyles,
  styleRangeKey,
} from "@/hooks/use-chapter-narration-styles";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { SegmentEditDrafts } from "@/hooks/use-segment-edit-drafts";
import type {
  AnalysisSnapshot,
  ByteRange,
  Chapter,
  Character,
  Segment,
} from "@/lib/bindings";
import type { CandidateOperationRegistry } from "@/lib/candidate-operations";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import {
  formatNarrationStyleNotice,
  formatUnitNarrationStyle,
  NARRATION_STYLE_CHOICES,
  type NarrationStyleChoice,
  narrationStyleLabels,
} from "@/lib/narration-style";
import { cn } from "@/lib/utils";
import { ChapterGroupVoicePanel } from "./chapter-group-voice-panel";
import { ChapterVoicePanel } from "./chapter-voice-panel";

export function ChapterInspector({
  projectId,
  chapter,
  snapshot,
  characters,
  inspectedSegment,
  narrationStyles,
  inspectedRange,
  attributionPending,
  edits,
  candidateId,
  candidateOperations,
  pauseOpen,
  audio,
  player,
  onCandidateSaved,
  onSaved,
  onEditBoundary,
  onLocate,
}: {
  projectId: string;
  chapter: Chapter;
  snapshot: AnalysisSnapshot | null;
  characters: Character[];
  inspectedSegment: Segment | null;
  narrationStyles: ChapterNarrationStyles;
  inspectedRange: ByteRange | undefined;
  attributionPending: boolean;
  edits: SegmentEditDrafts;
  candidateId: string | null;
  candidateOperations: CandidateOperationRegistry;
  pauseOpen: boolean;
  audio: ChapterAudio;
  player: Pick<ChapterPlayerSession, "start">;
  onCandidateSaved: () => Promise<void>;
  onSaved: (revision?: number) => Promise<void>;
  onEditBoundary: (segment: Segment, snapshot: AnalysisSnapshot) => void;
  onLocate: (range: ByteRange) => void;
}) {
  const { i18n, t } = useLingui();
  const styleSelectId = useId();
  const styleFeedbackId = useId();
  const inspectedUnit = audio.status?.arrangement.stale
    ? null
    : audio.status?.units.find(
        (u) =>
          inspectedRange &&
          u.range.start < inspectedRange.end &&
          u.range.end > inspectedRange.start,
      );
  // 重录此段：只对完整、与当前计划一致的当前采用版本开放，重录所选归属片段的全部单元。
  const retake =
    inspectedUnit?.status === "done" &&
    !audio.restartRequired &&
    audio.status?.run.adoption === "adopted" &&
    hasCompleteAudio(audio.status)
      ? {
          run: audio.status.run,
          units: audio.status.units
            .filter(
              (unit) =>
                (audio.mode === "narrator"
                  ? unit.index === inspectedUnit.index
                  : unit.segmentId === inspectedUnit.segmentId) &&
                unit.status === "done",
            )
            .map((unit) => unit.index),
        }
      : null;
  const parentRun =
    retake && (retake.run.kind === "retake" || retake.run.kind === "redo")
      ? retake.run.parentRunId
      : null;
  const candidateReviewId = snapshot ? candidateId : null;
  const showSegment = !!(inspectedSegment && snapshot?.versionId);
  const styleTargetRange = narrationStyles.ready
    ? audio.mode === "narrator" && inspectedUnit
      ? inspectedUnit.range
      : showSegment
        ? inspectedSegment.range
        : inspectedUnit?.range
    : undefined;
  const currentStyle: NarrationStyleChoice =
    (styleTargetRange ? narrationStyles.get(styleTargetRange) : null) ?? "auto";
  const styleNotice =
    styleTargetRange &&
    narrationStyles.notice?.rangeKey === styleRangeKey(styleTargetRange)
      ? narrationStyles.notice
      : null;
  const styleStatusMessage = !narrationStyles.error
    ? formatNarrationStyleNotice(styleNotice, i18n)
    : null;
  const styleDescribedBy =
    narrationStyles.error || styleStatusMessage ? styleFeedbackId : undefined;
  const unitStyleLabel = formatUnitNarrationStyle(inspectedUnit?.style, i18n);
  const inspectorEmpty =
    !candidateReviewId && !showSegment && !inspectedUnit;

  const narrationStyleRow = styleTargetRange ? (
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
              {i18n._(narrationStyleLabels[choice])}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      {narrationStyles.error ? (
        <p
          id={styleFeedbackId}
          role="alert"
          className="text-xs text-destructive"
        >
          <Trans>朗读语气保存失败，请重试。</Trans>
        </p>
      ) : styleStatusMessage ? (
        <p
          id={styleFeedbackId}
          role="status"
          className="text-xs text-muted-foreground"
        >
          {styleStatusMessage}
        </p>
      ) : null}
    </Field>
  ) : null;
  return (
    <div
      className={cn(
        "min-w-0 flex-col gap-4 p-4",
        pauseOpen ? "hidden" : "flex",
        inspectorEmpty && "flex-1",
      )}
    >
      {inspectedUnit && (
        <>
          <section className="flex flex-col items-start gap-2">
            <h3 className="text-sm font-semibold wrap-anywhere">
              {inspectedUnit.characterName ?? t`旁白`}
            </h3>
            <p className="text-xs wrap-anywhere text-muted-foreground">
              {inspectedUnit.model &&
                `${inspectedUnit.model.backend}/${inspectedUnit.model.model} · `}
              {inspectedUnit.voice} ·{" "}
              {inspectedUnit.mediaId
                ? t`音频已生成`
                : inspectedUnit.status === "failed"
                  ? t`生成失败`
                  : t`等待生成`}
              {unitStyleLabel && ` · ${unitStyleLabel}`}
              {inspectedUnit.durationMs != null &&
                ` · ${(inspectedUnit.durationMs / 1000).toFixed(2)}s`}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                disabled={!inspectedUnit.mediaId}
                onClick={() => void player.start(inspectedUnit.index)}
              >
                <Trans>从这里播放</Trans>
              </Button>
              {retake && (
                <Button
                  size="sm"
                  variant="outline"
                  data-action="chapter-audio-retake"
                  disabled={!!audio.active || audio.starting}
                  title={t`按相同的声音重新合成这一段，完成后由你决定是否采用`}
                  onClick={() => void audio.retake(retake.run.id, retake.units)}
                >
                  <Trans>重录此段</Trans>
                </Button>
              )}
              {parentRun && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={audio.deciding || !!audio.active}
                  onClick={() => void audio.decide(parentRun, "adopt")}
                >
                  <Trans>撤销上次重读</Trans>
                </Button>
              )}
              {parentRun && audio.decision && (
                <span role="alert">
                  <Trans>无法恢复原版，请检查版本历史。</Trans>
                </span>
              )}
            </div>
          </section>
          {!showSegment && !candidateReviewId && narrationStyleRow && (
            <>
              <Separator />
              {narrationStyleRow}
            </>
          )}
          {(candidateReviewId || showSegment) && <Separator />}
        </>
      )}
      {candidateReviewId && snapshot ? (
        <CandidateReview
          key={`${projectId}:${candidateReviewId}`}
          projectId={projectId}
          chapterId={chapter.id}
          candidateId={candidateReviewId}
          characters={characters}
          revision={snapshot.revision}
          operations={candidateOperations}
          onSaved={onCandidateSaved}
          onLocate={onLocate}
        />
      ) : showSegment ? (
        <>
          <SegmentInspector
            edits={edits}
            projectId={projectId}
            chapterId={chapter.id}
            snapshot={snapshot}
            onEditBoundary={onEditBoundary}
            segment={inspectedSegment}
            characters={characters}
            onSaved={onSaved}
            onLocate={onLocate}
          />
          {inspectedSegment.kind === "speech" && (
            <div>
              <GroupAttributionDialog
                key={`${chapter.id}:${inspectedSegment.id}`}
                snapshot={snapshot}
                segment={inspectedSegment}
                onSaved={onSaved}
              />
            </div>
          )}
          {narrationStyleRow && (
            <>
              <Separator />
              {narrationStyleRow}
            </>
          )}
          <Separator />
          {inspectedSegment.attribution.state === "group" &&
          snapshot.versionId ? (
            <ChapterGroupVoicePanel
              key={`${chapter.id}:${inspectedSegment.id}:${snapshot.versionId}`}
              projectId={projectId}
              chapterId={chapter.id}
              versionId={snapshot.versionId}
              segment={inspectedSegment}
              stale={snapshot.stale}
              onSaved={audio.refresh}
            />
          ) : (
            <ChapterVoicePanel
              key={projectId}
              projectId={projectId}
              chapter={chapter}
              characters={characters}
              segment={inspectedSegment}
              attributionPending={attributionPending}
              requestedTarget={null}
            />
          )}
        </>
      ) : inspectorEmpty ? (
        <AppState
          className="px-0"
          icon={ScanTextIcon}
          title={<Trans>选择正文片段</Trans>}
        />
      ) : null}
    </div>
  );
}
