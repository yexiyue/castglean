import { Trans, useLingui } from "@lingui/react/macro";
import { CandidateReview } from "@/components/analysis/candidate-review";
import { GroupAttributionDialog } from "@/components/analysis/group-attribution-dialog";
import { SegmentInspector } from "@/components/analysis/segment-inspector";
import { AppState } from "@/components/app-state";
import { ScanTextIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { LibraryVoiceName } from "@/components/voices/library-voice-name";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import type { ChapterNarrationStyles } from "@/hooks/use-chapter-narration-styles";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { SegmentEditDrafts } from "@/hooks/use-segment-edit-drafts";
import type {
  AnalysisSnapshot,
  ByteRange,
  Chapter,
  Character,
  FrozenVersions,
  Segment,
  VoiceRef,
} from "@/lib/bindings";
import type { CandidateOperationRegistry } from "@/lib/candidate-operations";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import { formatUnitNarrationStyle } from "@/lib/narration-style";
import { cn } from "@/lib/utils";
import { ChapterGroupVoicePanel } from "./chapter-group-voice-panel";
import { ChapterNarrationStyleField } from "./chapter-narration-style-field";
import { ChapterVoicePanel } from "./chapter-voice-panel";

export function ChapterInspector({
  projectId,
  chapter,
  snapshot,
  characters,
  inspectedSegment,
  narrationStyles,
  narratorVoice,
  autoStyle,
  inspectedRange,
  auditionRange,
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
  narratorVoice: VoiceRef | null;
  autoStyle: boolean;
  inspectedRange: ByteRange | undefined;
  auditionRange: ByteRange | undefined;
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
  const segment = showSegment ? inspectedSegment : null;
  const narrator = audio.mode === "narrator";
  const readByNarrator =
    !narrator &&
    inspectedUnit?.targetKind === "narrator" &&
    inspectedUnit.status !== "empty" &&
    segment &&
    inspectedUnit.segmentId === segment.id &&
    ["unknown", "ambiguous", "unassigned"].includes(segment.attribution.state);
  const range =
    narrator && inspectedUnit
      ? inspectedUnit.range
      : (segment?.range ?? inspectedUnit?.range);

  function renderStyle(
    boundVoice: VoiceRef | null,
    versions?: FrozenVersions | null,
  ) {
    if (!range || !narrationStyles.ready) return null;
    const voice = narrator ? narratorVoice : boundVoice;
    const model = voice?.kind === "preset" ? voice : inspectedUnit?.model;
    return (
      <>
        <Separator />
        <ChapterNarrationStyleField
          range={range}
          narrationStyles={narrationStyles}
          analyzedCue={segment?.cue}
          useAnalysis={!narrator && autoStyle}
          libraryId={voice?.kind === "library" ? voice.id : undefined}
          narratorProject={narrator ? projectId : undefined}
          versions={narrator ? undefined : versions}
          model={model}
        />
      </>
    );
  }

  const unitStyleLabel = formatUnitNarrationStyle(inspectedUnit?.style, i18n);
  const inspectorEmpty = !candidateReviewId && !showSegment && !inspectedUnit;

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
            {readByNarrator && (
              <p className="text-xs text-muted-foreground">
                {inspectedUnit.mediaId ? (
                  <Trans>本次由旁白代读，可正常收听。</Trans>
                ) : (
                  <Trans>本次由旁白代读。</Trans>
                )}
              </p>
            )}
            <p className="text-xs wrap-anywhere text-muted-foreground">
              {inspectedUnit.model &&
                `${inspectedUnit.model.backend}/${inspectedUnit.model.model} · `}
              {inspectedUnit.voice && (
                <>
                  {inspectedUnit.voice.kind === "library" ? (
                    <LibraryVoiceName id={inspectedUnit.voice.id} />
                  ) : (
                    inspectedUnit.voice.voice
                  )}
                  {" · "}
                </>
              )}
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
          {!showSegment && !candidateReviewId && renderStyle(null)}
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
          {inspectedSegment.attribution.state === "group" &&
          snapshot.versionId ? (
            <ChapterGroupVoicePanel
              key={`${chapter.id}:${inspectedSegment.id}:${snapshot.versionId}`}
              projectId={projectId}
              chapter={chapter}
              sourceRange={auditionRange}
              versionId={snapshot.versionId}
              segment={inspectedSegment}
              stale={snapshot.stale}
              onSaved={audio.refresh}
              renderStyle={renderStyle}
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
              sourceRange={auditionRange}
              renderStyle={renderStyle}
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
