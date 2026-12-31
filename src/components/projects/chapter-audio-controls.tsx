import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AudioSeekBar } from "@/components/audio-seek-bar";
import { ChapterDetails, ElapsedTime } from "@/components/generation-details";
import {
  type AppIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  HistoryIcon,
  LocateFixedIcon,
  SquareCheckIcon,
  SquareIcon,
  UsersRoundIcon,
  UserVoiceIcon,
} from "@/components/icons";
import {
  GenerationMeter,
  GenerationStatus,
} from "@/components/projects/generation-meter";
import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldLegend, FieldSet } from "@/components/ui/field";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { TtsArtifactRating } from "@/components/voices/tts-rating";
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import type { ChapterListening } from "@/hooks/use-chapter-listening";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import {
  type ChapterAudioRedo,
  type ChapterAudioRunView_Serialize as ChapterAudioRunView,
  type ChapterAudioStatusView_Serialize as ChapterAudioStatusView,
  commands,
} from "@/lib/bindings";
import {
  chapterAudioActive,
  chapterAudioModelList,
  chapterVersionTime,
  hasCompleteAudio,
  playablePreview,
  versionRole,
} from "@/lib/chapter-audio";
import { stopListeningBatch } from "@/lib/listening-ahead";
import { cn } from "@/lib/utils";
import { ChapterPlaybackClock } from "./chapter-playback-bar";
import { ChapterTransport } from "./chapter-transport";
import { PlaybackQueue, PlaybackQueueStatus } from "./playback-queue";
import { usePrepareListening } from "./prepare-listening";
import { SleepTimer } from "./sleep-timer";
import { useWorkspaceMode } from "./workspace-mode";

/** 一项内容拆到左区和右区后的两个落点；任一侧都可以没有内容。 */
type ZoneParts = {
  status?: React.ReactNode;
  action?: React.ReactNode;
};

/**
 * 播放停在缺口后的恢复。停点说明属于状态，留在左区；继续或重试是操作，交给右区。
 * 按任务与缺口记录检查结果，切换版本或缺口时不沿用上一次的结论。
 */
function usePlaybackGap({
  player,
  run,
  gapIndex,
  stoppedAfter,
  onStarted,
}: {
  player: ChapterPlayerSession;
  run: ChapterAudioStatusView | null | undefined;
  gapIndex: number | null | undefined;
  stoppedAfter: number | null | undefined;
  onStarted: () => void;
}): ZoneParts | null {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<{
    runId: string;
    gapIndex: number;
    mediaId: string;
    attempt: number;
    playable: boolean;
  }>();
  const runId = run?.run.id;
  const projectId = run?.run.projectId;
  const mediaId = run?.units.find(
    (unit) => unit.index === gapIndex && unit.status === "done",
  )?.mediaId;
  useEffect(() => {
    if (!mediaId || runId == null || projectId == null || gapIndex == null)
      return;
    let live = true;
    const finish = (playable: boolean) => {
      if (live) setChecked({ runId, gapIndex, mediaId, attempt, playable });
    };
    // Check the media header without preparing the full queue or its pauses.
    void commands.chapterAudioPlayback(projectId, runId, gapIndex, true).then(
      (plan) =>
        finish(
          plan.entries.some(
            (entry) =>
              entry.unitIndex === gapIndex && entry.mediaId === mediaId,
          ),
        ),
      () => finish(false),
    );
    return () => {
      live = false;
    };
  }, [attempt, gapIndex, mediaId, projectId, runId]);
  // 结论按任务与缺口归属。重新检查期间沿用上一次结论并置忙，按钮不卸载，键盘焦点不丢。
  const checkedMedia =
    checked &&
    checked.runId === runId &&
    checked.gapIndex === gapIndex &&
    checked.mediaId === mediaId
      ? checked
      : undefined;
  const checking = checkedMedia?.attempt !== attempt;
  const playable = checkedMedia?.playable;
  const failed = playable === false || player.state.failed;
  const failure = t`无法继续播放，请重试。`;
  const busy = checking || starting || player.state.active;

  async function resume() {
    if (!run || gapIndex == null) return;
    setStarting(true);
    try {
      await player.start(gapIndex, run, {
        resume: {
          checkpoint: player.state,
          onStarted: () => {
            if (button.current === document.activeElement) onStarted();
          },
        },
      });
    } finally {
      setStarting(false);
    }
  }

  if (!run || gapIndex == null || stoppedAfter == null) return null;
  const reason = t`已播到第 ${stoppedAfter} 段末尾`;
  const status = (
    <span role="status" className="min-w-0 truncate" title={reason}>
      {reason}
    </span>
  );
  if (playable === undefined) return { status };
  return {
    status,
    action: (
      <div className="flex min-w-0 items-center">
        {failed && (
          <span role="alert" className="sr-only">
            {failure}
          </span>
        )}
        <Button
          ref={button}
          size="sm"
          variant="outline"
          className="min-w-0"
          aria-disabled={busy}
          title={failed ? failure : reason}
          onClick={() => {
            if (busy) return;
            if (playable) void resume();
            else setAttempt((value) => value + 1);
          }}
        >
          {failed && <CircleAlertIcon className="text-destructive" />}
          <span className="truncate">
            {playable ? (
              <Trans comment="Start chapter audio at the first newly playable clip after a previous playback gap.">
                从这里继续
              </Trans>
            ) : (
              t`重试`
            )}
          </span>
        </Button>
      </div>
    ),
  };
}

function AudioIconButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  action,
  expanded,
  hint,
}: {
  hint?: string;
  action?: string;
  icon: AppIcon;
  label: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
  const tipId = useId();
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-action={action}
            size="icon-sm"
            variant="ghost"
            className={cn(
              "text-muted-foreground hover:text-foreground",
              expanded && "bg-accent text-foreground",
            )}
            aria-label={label}
            aria-description={hint}
            aria-describedby={hint ? tipId : undefined}
            aria-haspopup={
              action === "chapter-audio-check" ? "dialog" : undefined
            }
            aria-expanded={expanded}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent id={tipId}>
        {hint ? (
          <span className="flex flex-col gap-0.5">
            <span aria-hidden="true" className="font-medium">
              {label}
            </span>
            {hint}
          </span>
        ) : (
          label
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function BookAudioModeButton({
  mode,
  compact,
  failed,
  expanded,
  hint,
  onClick,
}: {
  mode: "narrator" | "multi_role";
  compact: boolean;
  failed?: boolean;
  expanded?: boolean;
  hint?: string;
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  const { t } = useLingui();
  const tipId = useId();
  const Icon = failed
    ? CircleAlertIcon
    : mode === "multi_role"
      ? UsersRoundIcon
      : UserVoiceIcon;
  const modeLabel = mode === "multi_role" ? t`多角色` : t`单音色`;
  const label = failed ? t`无法读取或保存本书的音频设置。` : t`本书音频设置`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-action="book-audio-settings"
            size="sm"
            variant="ghost"
            className={cn(
              "h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground",
              expanded && "bg-accent text-foreground",
              failed && "text-destructive hover:text-destructive",
            )}
            aria-label={label}
            aria-description={hint}
            aria-describedby={hint ? tipId : undefined}
            aria-haspopup="dialog"
            aria-expanded={expanded}
            onClick={onClick}
          />
        }
      >
        <Icon className="size-3.5" aria-hidden="true" />
        <span className={compact ? "@max-[1060px]/playback:hidden" : undefined}>
          {modeLabel}
        </span>
      </TooltipTrigger>
      <TooltipContent id={tipId}>
        {hint ? (
          <span className="flex flex-col gap-0.5">
            <span aria-hidden="true" className="font-medium">
              {label}
            </span>
            {hint}
          </span>
        ) : (
          label
        )}
      </TooltipContent>
    </Tooltip>
  );
}

/** 生成任务的就近操作。左区只留进度，这里的结果交给右区或版本详情浮层。 */
function GenerationControl({
  run,
  elsewhere,
  onCancel,
  onViewRun,
  size = "sm",
}: {
  run: ChapterAudioRunView;
  elsewhere: boolean;
  onCancel: () => void;
  onViewRun: () => void;
  size?: "xs" | "sm";
}) {
  const { t } = useLingui();
  if (elsewhere)
    return (
      <Button variant="ghost" size={size} onClick={onViewRun}>
        {t`查看`}
      </Button>
    );
  if (run.status === "cancelling") return null;
  return (
    <AudioIconButton icon={SquareIcon} label={t`停止生成`} onClick={onCancel} />
  );
}

function GenerationProgress({
  run,
  showElapsed = true,
  elsewhere,
  onCancel,
  onViewRun,
  controls = true,
}: {
  run: ChapterAudioRunView;
  showElapsed?: boolean;
  elsewhere: boolean;
  onCancel: () => void;
  onViewRun: () => void;
  /** 左区只显示进度时关闭，操作由右区单独渲染。 */
  controls?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <GenerationMeter run={run} elsewhere={elsewhere} />
      {showElapsed && <ElapsedTime start={Number(run.createdAt)} />}
      {elsewhere && (
        <span className="min-w-0 truncate" title={run.chapterTitle}>
          {run.chapterTitle}
        </span>
      )}
      {controls && (
        <GenerationControl
          run={run}
          elsewhere={elsewhere}
          onCancel={onCancel}
          onViewRun={onViewRun}
          size="xs"
        />
      )}
    </div>
  );
}

/** 重做范围的文案：有可沿用的音频时显示重做数量，否则是完整生成。 */
function RedoLabel({ redo }: { redo: ChapterAudioRedo | null }) {
  const { t } = useLingui();
  if (!redo || redo.inheritableUnits === 0) return t`生成新版本`;
  if (redo.redoUnits === 0) return t`生成新版本`;
  return <Plural value={redo.redoUnits} one="重做 # 段" other="重做 # 段" />;
}

function DecisionFailure({ failure }: { failure: "failed" | "conflict" }) {
  return (
    <span role="alert" className="text-destructive">
      {failure === "conflict" ? (
        <Trans>此版本与当前归属或声音不一致，无法采用</Trans>
      ) : (
        <Trans>未能完成，请重试</Trans>
      )}
    </span>
  );
}

/** 重录完成后的就地决定：试听、采用、放弃。不弹窗，不自动采用。 */
function PendingDecision({
  audio,
  pending,
  player,
}: {
  audio: ChapterAudio;
  pending: ChapterAudioStatusView;
  player: ChapterPlayerSession;
}) {
  const retaken = pending.units.find(
    (unit) => unit.index === pending.run.redoIndexes[0] && unit.mediaId,
  );
  const original = audio.priorComplete;
  const originalUnit =
    retaken &&
    original?.units.find(
      (unit) =>
        unit.mediaId &&
        unit.range.start === retaken.range.start &&
        unit.range.end === retaken.range.end,
    );
  return (
    // 试听、评价、决定各占一行：可选的评价不夹在试听与必做的决定之间。
    <div
      data-slot="chapter-audio-pending"
      className="flex min-w-0 flex-col gap-1.5"
    >
      <span>
        <Plural
          value={pending.run.redoIndexes.length}
          one="已重录 # 段，等待决定"
          other="已重录 # 段，等待决定"
        />
      </span>
      <div className="flex flex-wrap items-center gap-1">
        {original && originalUnit && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              void player.start(originalUnit.index, original, {
                clipOnly: true,
              })
            }
          >
            <Trans>试听当前片段</Trans>
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={!retaken}
          onClick={() => {
            if (retaken)
              void player.start(retaken.index, pending, { clipOnly: true });
          }}
        >
          <Trans>试听重录片段</Trans>
        </Button>
      </div>
      <RetakeRatings status={pending} />
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            data-action="chapter-audio-reject"
            disabled={audio.deciding}
            onClick={() => {
              // 放弃正在试听的重录版本时停止播放，不让已丢弃的音频继续播放。
              if (player.state.target?.runId === pending.run.id) player.stop();
              void audio.decide(pending.run.id, "reject");
            }}
          >
            <Trans>放弃</Trans>
          </Button>
          {audio.viewing && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => audio.viewVersion(null)}
            >
              <Trans>返回章节状态</Trans>
            </Button>
          )}
        </div>
        <Button
          size="xs"
          data-action="chapter-audio-adopt"
          disabled={audio.deciding}
          onClick={() => void audio.decide(pending.run.id, "adopt")}
        >
          <Trans>采用</Trans>
        </Button>
      </div>
      {audio.decision && <DecisionFailure failure={audio.decision} />}
    </div>
  );
}

/** 查看历史版本：标明可否采用，并提供返回当前版本。 */
function HistoryView({
  audio,
  status,
  onAdopt,
}: {
  audio: ChapterAudio;
  status: ChapterAudioStatusView;
  onAdopt: () => void;
}) {
  const adoptable =
    status.run.status === "succeeded" &&
    !status.arrangement.stale &&
    status.run.adoption !== "adopted";
  return (
    <div
      data-slot="chapter-audio-history"
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      <span className="w-full">
        {status.run.adoption === "adopted" ? (
          <Trans>正在查看当前版本</Trans>
        ) : (
          <Trans>正在查看历史版本</Trans>
        )}
      </span>
      {status.run.kind === "retake" && status.run.status === "succeeded" && (
        <RetakeRatings status={status} />
      )}
      {status.run.adoption !== "adopted" &&
        (adoptable ? (
          <Button
            size="xs"
            data-action="chapter-audio-adopt"
            disabled={audio.deciding}
            onClick={onAdopt}
          >
            <Trans>采用此版本</Trans>
          </Button>
        ) : (
          status.run.status === "succeeded" && (
            <span className="w-full text-muted-foreground">
              <Trans>与当前归属或声音不一致，不可采用</Trans>
            </span>
          )
        ))}
      {audio.decision && <DecisionFailure failure={audio.decision} />}
      <Button size="xs" variant="ghost" onClick={() => audio.viewVersion(null)}>
        {status.run.adoption === "adopted" ? (
          <Trans>返回章节状态</Trans>
        ) : (
          <Trans>返回当前版本</Trans>
        )}
      </Button>
    </div>
  );
}

function RetakeRatings({ status }: { status: ChapterAudioStatusView }) {
  const { projectId, id, redoIndexes } = status.run;
  return status.units
    .filter((unit) => unit.mediaId && redoIndexes.includes(unit.index))
    .map((unit) => {
      const number = unit.index + 1;
      return (
        <FieldSet
          key={unit.mediaId}
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {redoIndexes.length > 1 && (
            <FieldLegend
              variant="label"
              className="text-muted-foreground data-[variant=label]:text-xs"
            >
              <Trans>第 {number} 段</Trans>
            </FieldLegend>
          )}
          <span className="text-xs text-muted-foreground">
            <Trans comment="重录结果评价的引导词">这段重录</Trans>
          </span>
          <TtsArtifactRating
            read={() => commands.ttsRetakeRating(projectId, id, unit.index)}
            write={(rating) =>
              commands.ttsRateRetake(projectId, id, unit.index, rating)
            }
          />
        </FieldSet>
      );
    });
}

function VersionDescription({ run }: { run: ChapterAudioRunView }) {
  const { t } = useLingui();
  switch (versionRole(run)) {
    case "current":
      return <Trans>当前版本</Trans>;
    case "pending":
      return <Trans>待采用</Trans>;
    default:
      if (run.kind === "retake")
        return (
          <Plural
            value={run.redoIndexes.length}
            one="重录 # 段"
            other="重录 # 段"
          />
        );
      if (run.kind === "redo")
        return t`沿用 ${run.inheritedUnits} 段，重做 ${run.redoIndexes.length} 段`;
      return (
        <Trans comment="Version menu label for the initial full-chapter synthesis.">
          整章生成
        </Trans>
      );
  }
}

/** 版本列表：最近在前，标明当前采用与待采用；选择即查看该版本。 */
function VersionMenu({ audio }: { audio: ChapterAudio }) {
  const { i18n, t } = useLingui();
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t`版本`}
                  data-slot="chapter-audio-versions"
                />
              }
            />
          }
        >
          <HistoryIcon />
        </TooltipTrigger>
        <TooltipContent>
          <Trans>版本历史</Trans>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent className="max-w-[calc(100vw-1.5rem)] data-[slot=dropdown-menu-content]:w-72">
        {audio.versions?.map((run) => {
          const time = chapterVersionTime(run.createdAt, i18n.locale);
          return (
            <DropdownMenuItem
              key={run.id}
              closeOnClick
              aria-current={versionRole(run) === "current" ? "true" : undefined}
              onClick={() => audio.viewVersion(run.id)}
            >
              <div className="min-w-0">
                <VersionDescription run={run} />
                {run.models.length > 0 && (
                  <p className="text-xs wrap-anywhere text-muted-foreground">
                    {chapterAudioModelList(run.models)}
                  </p>
                )}
              </div>
              {time && (
                <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                  {time}
                </span>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 左区状态与右区操作共用的生成恢复内容。 */
type Recovery = ZoneParts & { locate?: React.ReactNode };

/** 失败或中断后的说明留在左区；继续、重试和定位原文是操作，交给右区。 */
function useGenerationRecovery({
  audio,
  listeningIssue,
  onStart,
  onLocate,
}: {
  audio: ChapterAudio;
  listeningIssue: boolean;
  onStart: (restart?: boolean) => void;
  onLocate: (range: { start: number; end: number }) => void;
}): Recovery {
  const { t } = useLingui();
  const status = audio.status;
  const run = status?.run;
  const unavailable = audio.restartRequired;
  if (run && !chapterAudioActive(run.status) && run.status !== "succeeded") {
    // The host validates a frozen recording on resume. Strict creation checks
    // may still flag dialogue that was already read by the narrator.
    const multiRole = audio.mode === "multi_role";
    const ready = (multiRole && !unavailable) || audio.preflight === "ready";
    const offer = !multiRole || (!listeningIssue && (ready || audio.starting));
    const failed = run.status === "failed";
    const failedUnit = status.units.find(
      (unit) => unit.index === run.failedIndex,
    );
    const reasons: Record<string, string> = {
      preparing_resources: t`模型资源正在准备`,
      source_unavailable: t`无法读取原文`,
      engine_load_failed: t`模型加载失败`,
      audio_format_changed: t`音频格式不一致`,
      audio_write_failed: t`音频写入失败`,
      concat_failed: t`整章拼接失败`,
      no_speakable_text: t`没有可朗读的内容`,
    };
    const reason = failed && run.error ? reasons[run.error] : undefined;
    const failedHere = failed && !!failedUnit && !unavailable;
    let message = t`${run.completedUnits}/${run.unitCount}`;
    if (unavailable) message = t`原文范围、声音或合成设置已变更`;
    else if (audio.failure === "busy") message = t`引擎正在忙`;
    else if (audio.failure === "failed") message = t`未能开始生成`;
    else if (failed) message = reason ?? t`生成失败`;

    let action: React.ReactNode = t`继续生成`;
    if (unavailable) action = <RedoLabel redo={audio.redo} />;
    else if (failed) action = t`重试`;
    return {
      action: offer && (
        <Button
          size="sm"
          data-action="chapter-audio-primary"
          disabled={audio.starting || !!audio.active || !ready}
          onClick={() => onStart(unavailable)}
        >
          {action}
        </Button>
      ),
      status: (
        <span className="min-w-0 truncate" title={message}>
          {failedHere ? (
            <>
              <Trans>第 {failedUnit.index + 1} 段失败</Trans>
              {reason && ` · ${reason}`}
            </>
          ) : (
            message
          )}
        </span>
      ),
      locate: failedHere && (
        <Button
          size="sm"
          variant="ghost"
          className="min-w-0"
          title={message}
          onClick={() => onLocate(failedUnit.range)}
        >
          <span className="truncate">
            <Trans>定位原文</Trans>
          </span>
        </Button>
      ),
    };
  }
  if (audio.failure === "busy" || audio.failure === "failed") {
    return {
      status: (
        <span role="alert" className="truncate">
          {audio.failure === "busy" ? t`引擎正在忙` : t`未能开始生成`}
        </span>
      ),
    };
  }
  return {};
}

/** 当前需要在浮层里展开的版本详情：待采用、所查看的版本或未沿用的停顿。 */
function useVersionDetails(audio: ChapterAudio, activeHere: boolean) {
  const { t } = useLingui();
  const { status, active, pending, viewing } = audio;
  // 返回已收窄的对象本身，右区入口据此渲染，不必再次判空。
  const decision = pending && !activeHere ? pending : null;
  const history = viewing && status && !pending ? status : null;
  const droppedPauses = viewing ? 0 : (status?.run.droppedPauses ?? 0);
  let label: string | null = null;
  if (decision) label = t`待采用`;
  else if (history) {
    label =
      history.run.adoption === "adopted"
        ? t`当前版本`
        : t({
            message: "历史版本",
            comment:
              "Playback bar button for actions on the version currently being viewed.",
          });
  } else if (!active && droppedPauses > 0) {
    label = t({
      message: "停顿变更",
      comment:
        "Playback bar summary for pauses that could not carry over to a new audio version.",
    });
  }
  return { label, decision, history, droppedPauses };
}

/** 左区的版本摘要。有待展开的详情时让位给右区入口，浮层里再显示完整内容。 */
function VersionDetailsStatus({
  audio,
  activeHere,
  summary,
}: {
  audio: ChapterAudio;
  activeHere: boolean;
  summary: React.ReactNode;
}) {
  const { t } = useLingui();
  const { label, decision } = useVersionDetails(audio, activeHere);
  return (
    <>
      {!label && <div className="min-w-0 truncate">{summary}</div>}
      {decision && <span role="status" className="sr-only">{t`待采用`}</span>}
    </>
  );
}

/** 右区的版本入口：打开待采用决定、历史版本或停顿说明；没有详情时承载工作流任务。 */
function VersionDetailsAction({
  audio,
  chapterId,
  player,
  activeHere,
  progress,
  nextAction,
}: {
  audio: ChapterAudio;
  chapterId: string;
  player: ChapterPlayerSession;
  activeHere: boolean;
  progress: React.ReactNode;
  nextAction: React.ReactNode;
}) {
  const { label, decision, history, droppedPauses } = useVersionDetails(
    audio,
    activeHere,
  );
  // 工作流任务有进行中的生成时放在浮层里，否则留在右区，两种情况下都可达。
  if (!label) return nextAction ?? null;
  return (
    <Popover key={`${chapterId}:${audio.mode}:${label}`}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            className="min-w-0 @max-[1000px]/playback:px-1"
          />
        }
      >
        <span className="truncate">{label}</span>
        <ChevronUpIcon />
      </PopoverTrigger>
      <PopoverContent side="top" align="end">
        <PopoverTitle className="sr-only">{label}</PopoverTitle>
        {decision && (
          <PendingDecision audio={audio} pending={decision} player={player} />
        )}
        {history && (
          <HistoryView
            audio={audio}
            status={history}
            onAdopt={() => void audio.decide(history.run.id, "adopt")}
          />
        )}
        {droppedPauses > 0 && (
          <p className="text-muted-foreground">
            <Plural
              value={droppedPauses}
              one="# 处停顿因边界变化未沿用"
              other="# 处停顿因边界变化未沿用"
            />
          </p>
        )}
        {progress}
        {nextAction}
      </PopoverContent>
    </Popover>
  );
}

export function ChapterAudioControls({
  audio,
  chapterId,
  onViewRun,
  nextAction,
  chapterTitle,
  queue,
  player,
  open,
  narratorSelected,
  settingsFailed,
  settingsOpen,
  showSettingsHint,
  onOptions,
  onStart,
  onCheck,
  checkOpen,
  listening,
  onLocate,
  onReturn,
}: {
  audio: ChapterAudio;
  chapterId: string;
  onViewRun: (run: ChapterAudioRunView) => void;
  nextAction?: React.ReactNode;
  chapterTitle: string;
  queue: PlaybackQueueState;
  player: ChapterPlayerSession;
  open: boolean;
  narratorSelected: boolean;
  settingsFailed?: boolean;
  settingsOpen?: boolean;
  showSettingsHint?: boolean;
  onOptions: () => void;
  onStart: (restart?: boolean) => void;
  onCheck?: (trigger: HTMLButtonElement) => void;
  checkOpen?: boolean;
  listening: ChapterListening;
  onLocate: (range: { start: number; end: number }) => void;
  onReturn: () => void;
}) {
  const { t } = useLingui();
  const status = audio.status;
  const active = audio.active;
  const { state } = player;
  const primaryButton = useRef<HTMLButtonElement>(null);
  const pending = audio.pending;
  const viewing = audio.viewing;
  // 查看历史版本时，播放控件针对所查看的版本；否则针对当前采用版本。
  const current = viewing
    ? status
    : (audio.priorComplete ?? (pending ? null : status));
  const gapRun = [status, current].find(
    (item) =>
      item &&
      state.target &&
      item.run.projectId === state.target.projectId &&
      item.run.id === state.target.runId,
  );
  const recovery = useGenerationRecovery({
    audio,
    listeningIssue: !!listening.issue,
    onStart,
    onLocate,
  });
  const inCharacterCenter = useWorkspaceMode()?.section === "characters";
  const elsewhere =
    state.target &&
    (inCharacterCenter || state.target.runId !== status?.run.id);
  const target = state.target;
  const controlsActive =
    state.active && (!viewing || target?.runId === current?.run.id);
  const toggleLabel = open ? t`收起轨道` : t`更多播放与制作操作`;
  let idleLabel = t`暂无音频`;
  if (!audio.desktop) idleLabel = t`请在桌面应用中制作音频`;
  else if (audio.readState === "loading") idleLabel = t`正在读取章节音频…`;
  else if (audio.mode === "narrator" && audio.checking)
    idleLabel = t`正在检查制作条件`;
  else if (audio.readState === "failed") idleLabel = t`章节音频读取失败`;
  const needsNarrator = audio.mode === "narrator" && !narratorSelected;
  const multiRole = audio.mode === "multi_role";
  const preview = useMemo(() => playablePreview(current), [current]);
  const retry =
    state.failed &&
    state.gapIndex == null &&
    (!viewing || target?.runId === current?.run.id);
  const sessionClock = controlsActive || retry;
  const browsing = queue.waiting
    ? queue.projectId !== audio.projectId ||
      queue.waiting.chapterId !== chapterId
    : !!target &&
      sessionClock &&
      (target.projectId !== audio.projectId || target.chapterId !== chapterId);
  const selectedTitle = browsing ? chapterTitle : null;
  const playbackNotice = retry
    ? t`播放失败`
    : state.gapIndex == null &&
      (queue.management?.error ?? queue.rowError?.message);
  const duration = queue.waiting
    ? 0
    : sessionClock
      ? state.duration
      : (preview?.duration ?? 0);
  const seekable =
    sessionClock ||
    (!player.continuousControl &&
      state.gapIndex == null &&
      !state.finishedChapter);
  const activeHere =
    active?.chapterId === chapterId && active.mode === audio.mode;
  const preparation = usePrepareListening({
    projectId: audio.projectId,
    chapterId,
    scope:
      audio.desktop &&
      !status &&
      !preview &&
      !listening.preparing &&
      (!multiRole || listening.prepareSpeech)
        ? JSON.stringify([
            audio.projectId,
            chapterId,
            audio.device,
            audio.mode,
            multiRole && listening.preparationKey,
          ])
        : null,
    device: audio.device,
    multi: multiRole
      ? {
          modelKey: listening.modelKey,
          analyze: listening.parallelAnalysis,
          analysisFailed: listening.analysisFailed,
          analysisReady: listening.analysisReady,
          analyzing: listening.analyzing,
        }
      : undefined,
    ready: multiRole
      ? !listening.disabled && listening.modelKey !== undefined
      : audio.preflight === "ready",
    blocked:
      !multiRole &&
      (audio.preflight === "blocked" || audio.preflight === "failed"),
    hasVoice: narratorSelected,
    onListen: multiRole ? listening.start : () => onStart(),
  });
  const gap = usePlaybackGap({
    player,
    run: gapRun,
    gapIndex: state.gapIndex,
    stoppedAfter:
      state.stoppedAfterIndex == null ? null : state.stoppedAfterIndex + 1,
    onStarted: () => primaryButton.current?.focus({ preventScroll: true }),
  });
  const buffering = playbackNotice == null && state.bufferIntent != null;
  const stoppedAtGap =
    !playbackNotice &&
    !buffering &&
    !!gapRun &&
    state.gapIndex != null &&
    state.stoppedAfterIndex != null;

  function startCurrent(pausedAt?: number) {
    if (!current || !preview) return;
    const complete = hasCompleteAudio(current);
    const follow =
      !viewing && !pending && current.run.id === status?.run.id && complete;
    void player.start(preview.index, current, {
      follow,
      continueBook: follow,
      listeningEntry: complete && !follow ? "version" : undefined,
      pausedAt,
    });
  }

  let previewLabel = t`试听已生成片段`;
  if (viewing) previewLabel = t`播放此版本`;
  else if (pending && current) previewLabel = t`播放当前版本`;
  else if (current?.run.id !== status?.run.id) previewLabel = t`播放旧版本`;
  else if (current && hasCompleteAudio(current)) previewLabel = t`播放整章`;

  const checkFailed = audio.preflight === "failed";
  const blocked = !!audio.blockers?.length || checkFailed;
  // A strict production check never gates personal multi-voice listening or an existing recording.
  const needsCheck = !multiRole && !preview && !preparation && blocked;
  const showCheck =
    audio.desktop &&
    !!onCheck &&
    !activeHere &&
    !listening.preparing &&
    (multiRole ? listening.analysisReady || blocked : blocked);
  const showNewVersion =
    audio.restartRequired &&
    status?.run.status === "succeeded" &&
    audio.preflight === "ready";
  const listen = multiRole && !showNewVersion;
  const showStart =
    audio.desktop &&
    !activeHere &&
    !listening.preparing &&
    !needsCheck &&
    !viewing &&
    !pending &&
    audio.readState === "ready" &&
    !recovery.action &&
    (!status ||
      showNewVersion ||
      (multiRole && !preview && status.run.status !== "succeeded"));
  const startLabel = listen
    ? listening.label
    : needsNarrator
      ? t`选择旁白音色`
      : t`开始听`;
  const startAction = listen
    ? listening.start
    : needsNarrator
      ? onOptions
      : () => onStart(showNewVersion);
  const startDisabled = listen
    ? listening.disabled
    : !!audio.active ||
      audio.starting ||
      listening.running ||
      (!needsNarrator && audio.preflight !== "ready");
  const listeningIssue =
    multiRole && !listening.preparing && !preview && listening.issue;
  // 只有全新收听占用播放位。已有录音、恢复和另一章的会话继续使用原走带。
  const firstListen =
    showStart &&
    !status &&
    !active &&
    !preview &&
    !sessionClock &&
    !player.continuousControl &&
    !buffering &&
    state.gapIndex == null &&
    !preparation &&
    (multiRole ? listening.canStartListening : !needsNarrator);
  // The headphones already open the voice picker. Keep just the recovery action
  // while the suggested model is being prepared.
  const startOnRight = showStart && !firstListen && !preparation?.action;
  const showVersions =
    audio.desktop &&
    !!status &&
    ((audio.versions?.length ?? 0) > 1 || viewing || !!pending);
  const cancelActive = () => {
    if (!active) return;
    const batch = queue.batch;
    if (
      batch?.status === "running" &&
      batch.chapters.some((item) => item.runId === active.id)
    )
      void stopListeningBatch(batch.projectId, batch.id)
        .finally(queue.refresh)
        .catch(() => {});
    else void audio.cancel(active.id);
  };
  const viewActive = () => active && onViewRun(active);
  // 左区只放进度；右区和版本详情浮层各自渲染对应的操作。
  const progress = active && (
    <GenerationProgress
      run={active}
      elsewhere={!activeHere}
      controls={false}
      showElapsed={!sessionClock || queue.open}
      onCancel={cancelActive}
      onViewRun={viewActive}
    />
  );
  const progressDetails = active && (
    <GenerationProgress
      run={active}
      elsewhere={!activeHere}
      onCancel={cancelActive}
      onViewRun={viewActive}
    />
  );
  // Returning to the playing clip also opens its production view for the same mode.
  const returnOpensRun =
    state.active &&
    state.unit &&
    active &&
    active.mode === audio.mode &&
    active.id === target?.runId &&
    active.chapterId !== chapterId;
  const progressControl = active && !returnOpensRun && (
    <GenerationControl
      run={active}
      elsewhere={!activeHere}
      onCancel={cancelActive}
      onViewRun={viewActive}
    />
  );
  const recoveryShown =
    !activeHere && !needsCheck && !viewing && !pending && !listening.preparing;
  const backgroundProgress =
    active &&
    queue.projectId === active.projectId &&
    (queue.waiting ||
      (controlsActive &&
        (target?.runId === active.id ||
          target?.chapterId !== active.chapterId)));
  // Keep the current chapter's real stage visible during playback. When the
  // queue is open it takes over the meter so there is only one progress label.
  const playingRun =
    activeHere && active?.id === target?.runId && !queue.waiting;
  let summary: React.ReactNode;
  if (active && (!backgroundProgress || (playingRun && !queue.open)))
    summary = progress;
  else if (!browsing && !queue.waiting && recoveryShown && recovery.status)
    summary = recovery.status;
  else if (!sessionClock && !queue.waiting) {
    if (listening.preparing || (audio.startingHere && !active))
      summary = (
        <GenerationStatus
          label={
            listening.preparing
              ? listening.label
              : firstListen
                ? t`正在准备收听`
                : t`正在检查制作条件`
          }
          value={null}
        />
      );
    else if (listeningIssue && !preparation?.status)
      summary = <span role="alert">{listeningIssue}</span>;
    else if (needsCheck)
      summary = checkFailed ? t`生成前检查失败` : t`请检查朗读设置`;
    else if (
      current &&
      hasCompleteAudio(current) &&
      (audio.restartRequired || current.run.id !== status?.run.id)
    )
      summary = t`旧版音频`;
    else if (!status && !audio.failure && !preparation?.status)
      summary = (
        <span role={audio.readState === "failed" ? "alert" : "status"}>
          {firstListen && !audio.checking && chapterTitle
            ? chapterTitle
            : idleLabel}
        </span>
      );
  }
  const details = useVersionDetails(audio, activeHere);
  // 任务操作与播放器工具图标之间用一条分隔线划界；只有工具图标时不画。
  const hasActions =
    (stoppedAtGap && !!gap?.action) ||
    buffering ||
    (!!elsewhere && state.active) ||
    !!details.label ||
    !!nextAction ||
    !!active ||
    !!preparation?.action ||
    (recoveryShown && !!(recovery.locate || recovery.action)) ||
    (showCheck && needsCheck) ||
    startOnRight ||
    (audio.desktop && audio.readState === "failed");

  return (
    <section
      aria-label={t`章节播放控制`}
      data-slot="chapter-playback-bar"
      className="@container/playback relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(min-content,1fr)] items-center px-2"
    >
      {seekable && duration > 0 && (
        <AudioSeekBar
          key={sessionClock ? target?.runId : current?.run.id}
          time={sessionClock ? state.time : 0}
          duration={duration}
          onSeek={sessionClock ? player.seek : startCurrent}
        />
      )}
      {/* 左区只读，播放与开听在中央，其他操作留在右区。 */}
      <div
        data-slot="playback-status"
        className="mr-2 flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums @max-[480px]/playback:col-span-3"
      >
        <PlaybackQueueStatus queue={queue} />
        {!sessionClock && !queue.waiting && preparation?.status}
        <VersionDetailsStatus
          audio={audio}
          activeHere={activeHere}
          summary={summary}
        />
        {playbackNotice ? (
          <span
            role="status"
            title={playbackNotice}
            className="ml-auto max-w-[50%] min-w-0 shrink-0 truncate text-foreground"
          >
            {playbackNotice}
          </span>
        ) : buffering ? (
          <span role="status" className="ml-auto min-w-0 shrink-0 truncate">
            <Trans>正在缓冲</Trans>
          </span>
        ) : stoppedAtGap ? (
          gap?.status
        ) : state.gapIndex != null && target ? (
          <span
            className="ml-auto min-w-0 truncate"
            role="status"
            title={t`「${target.chapterTitle}」有后续片段暂不可播放。`}
          >
            <Trans>「{target.chapterTitle}」有后续片段暂不可播放。</Trans>
          </span>
        ) : (
          (!active || controlsActive) &&
          duration > 0 && (
            <span className="ml-auto max-w-full min-w-0 shrink-0 truncate whitespace-nowrap">
              <ChapterPlaybackClock
                time={controlsActive ? state.time : 0}
                duration={duration}
                clock={
                  controlsActive
                    ? state.clock
                    : preview?.chapterClock
                      ? "chapter"
                      : "range"
                }
              />
            </span>
          )
        )}
      </div>
      <ChapterTransport
        player={player}
        queue={queue}
        primaryButton={primaryButton}
        firstListen={
          firstListen
            ? { label: startLabel, start: startAction, disabled: startDisabled }
            : undefined
        }
        versionId={viewing ? (current?.run.id ?? null) : undefined}
        preview={
          preview ? { label: previewLabel, start: startCurrent } : undefined
        }
      />
      {/* 右区集中全部操作：随状态出现的上下文操作、次要入口、主操作，分隔线之后是锚定右缘的工具图标。 */}
      <div
        data-slot="playback-actions"
        className="col-start-3 ml-2 flex min-w-0 items-center justify-end gap-1 py-1 [&>[data-action=chapter-audio-primary]]:min-w-0"
      >
        {stoppedAtGap && gap?.action}
        {buffering && (
          <Button size="sm" variant="ghost" onClick={player.stop}>
            <Trans>停止</Trans>
          </Button>
        )}
        {elsewhere && state.active && (
          <AudioIconButton
            icon={LocateFixedIcon}
            label={t`返回播放位置`}
            disabled={!state.unit}
            onClick={onReturn}
          />
        )}
        <VersionDetailsAction
          audio={audio}
          chapterId={chapterId}
          player={player}
          activeHere={activeHere}
          progress={progressDetails}
          nextAction={nextAction}
        />
        {progressControl}
        {preparation?.action}
        {recoveryShown && recovery.locate}
        {recoveryShown && recovery.action}
        {showCheck && needsCheck && (
          <Button
            size="sm"
            variant="outline"
            className="min-w-0"
            data-action="chapter-audio-check"
            aria-haspopup="dialog"
            aria-expanded={checkOpen}
            onClick={(event) => onCheck?.(event.currentTarget)}
          >
            <CircleAlertIcon aria-hidden="true" />
            <span className="truncate">
              {checkFailed ? t`重新检查生成条件` : t`生成前检查`}
            </span>
          </Button>
        )}
        {listeningIssue && !preparation?.action && listening.recovery && (
          <Button
            variant="outline"
            size="sm"
            onClick={listening.recovery.action}
          >
            {listening.recovery.label}
          </Button>
        )}
        {showStart && multiRole && listening.quickNarrator && (
          <Button variant="outline" size="sm" onClick={listening.quickNarrator}>
            <Trans>切换单音色</Trans>
          </Button>
        )}
        {startOnRight && (
          <Button
            size="sm"
            data-action="chapter-audio-primary"
            disabled={startDisabled}
            title={selectedTitle ?? undefined}
            onClick={startAction}
          >
            {showNewVersion ? (
              <RedoLabel redo={audio.redo} />
            ) : (
              <span className="truncate">
                {selectedTitle
                  ? t`${startLabel} · ${selectedTitle}`
                  : startLabel}
              </span>
            )}
          </Button>
        )}
        {audio.desktop && audio.readState === "failed" && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void audio.refresh().catch(() => {})}
          >{t`重新读取`}</Button>
        )}
        {hasActions && (
          <span aria-hidden="true" className="h-4 w-px bg-border" />
        )}
        {/* 播放器工具图标作为一组锚定右缘，换行时也不会被拆开。 */}
        <div className="flex shrink-0 items-center gap-1">
          {showCheck && !needsCheck && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    className="text-muted-foreground hover:text-foreground"
                    data-action="chapter-audio-check"
                    aria-label={t`生成前检查`}
                    aria-haspopup="dialog"
                    aria-expanded={checkOpen}
                    onClick={(event) => onCheck?.(event.currentTarget)}
                  />
                }
              >
                <SquareCheckIcon aria-hidden />
              </TooltipTrigger>
              <TooltipContent>{t`生成前检查`}</TooltipContent>
            </Tooltip>
          )}
          {status && (!active || active.id === status.run.id) && (
            <ChapterDetails status={status} />
          )}
          {audio.desktop && <SleepTimer />}
          <PlaybackQueue
            queue={queue}
            progress={backgroundProgress ? progress : undefined}
            onReturn={onReturn}
          />
          {audio.desktop && (
            <BookAudioModeButton
              compact={!!details.label || startOnRight}
              mode={audio.mode}
              failed={settingsFailed}
              expanded={settingsOpen}
              hint={
                showSettingsHint
                  ? t`选择旁白音色，或切换多角色朗读。`
                  : undefined
              }
              onClick={onOptions}
            />
          )}
          {open && showVersions && <VersionMenu audio={audio} />}
          {status && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <CollapsibleTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        className="group/clip-track"
                        data-action="toggle-clip-track"
                        aria-label={toggleLabel}
                      />
                    }
                  />
                }
              >
                <ChevronDownIcon className="group-aria-expanded/clip-track:rotate-180 motion-safe:transition-transform motion-safe:duration-150" />
              </TooltipTrigger>
              <TooltipContent>{toggleLabel}</TooltipContent>
            </Tooltip>
          )}
        </div>
      </div>
    </section>
  );
}
