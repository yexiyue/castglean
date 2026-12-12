import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  type AppIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  HeadphonesIcon,
  HistoryIcon,
  LocateFixedIcon,
  SquareIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { QueueWorkspace } from "@/hooks/use-playback-queue";
import { usePlaybackQueue } from "@/hooks/use-playback-queue";
import {
  type ChapterAudioRedo,
  type ChapterAudioRunView_Serialize as ChapterAudioRunView,
  type ChapterAudioStatusView_Serialize as ChapterAudioStatusView,
  commands,
} from "@/lib/bindings";
import {
  chapterAudioActive,
  chapterAudioModelList,
  derivedProgress,
  hasCompleteAudio,
  playablePreview,
  versionRole,
} from "@/lib/chapter-audio";
import { cn } from "@/lib/utils";
import { ChapterPlaybackClock } from "./chapter-playback-bar";
import { ChapterSeekBar } from "./chapter-seek-bar";
import { ChapterTransport } from "./chapter-transport";
import { PlaybackQueue, PlaybackQueueStatus } from "./playback-queue";
import { usePrepareNarrator } from "./prepare-narrator";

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
}: {
  action?: string;
  icon: AppIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
}) {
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
            aria-expanded={expanded}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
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
  elsewhere,
  onCancel,
  onViewRun,
  controls = true,
}: {
  run: ChapterAudioRunView;
  elsewhere: boolean;
  onCancel: () => void;
  onViewRun: () => void;
  /** 左区只显示进度时关闭，操作由右区单独渲染。 */
  controls?: boolean;
}) {
  const { t } = useLingui();
  const cancelling = run.status === "cancelling";
  // 派生任务只统计实际处理的单元：沿用的音频在建立时即为已定，不进入进度。
  const derived = derivedProgress(run);
  const counted =
    run.unitCount > 0 &&
    run.stage === "generating" &&
    (derived.total > 0 || run.inheritedUnits === 0);
  const ratio = counted
    ? Math.min(
        (run.inheritedUnits > 0 ? derived.done : run.completedUnits) /
          (run.inheritedUnits > 0 ? derived.total : run.unitCount),
        1,
      )
    : null;
  const redoing = run.inheritedUnits > 0;
  let label = redoing
    ? t`重做中 ${derived.done}/${derived.total}`
    : t`生成中 ${run.completedUnits}/${run.unitCount}`;
  if (cancelling)
    label =
      ratio == null
        ? t`停止中`
        : redoing
          ? t`停止中 ${derived.done}/${derived.total}`
          : t`停止中 ${run.completedUnits}/${run.unitCount}`;
  else if (run.stage === "concatenating") label = t`拼接中`;
  else if (run.stage === "loading") label = t`加载模型中`;
  else if (run.stage === "queued") label = t`等待引擎`;
  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <svg
        role="progressbar"
        aria-label={
          elsewhere ? t`「${run.chapterTitle}」的生成进度` : t`生成进度`
        }
        aria-valuenow={ratio == null ? undefined : Math.round(ratio * 100)}
        aria-valuetext={label}
        viewBox="0 0 24 24"
        className={
          ratio == null
            ? "size-5 shrink-0 fill-none motion-safe:animate-spin"
            : "size-5 shrink-0 -rotate-90 fill-none"
        }
        strokeWidth="2"
      >
        <circle cx="12" cy="12" r="9" className="stroke-border" />
        <circle
          cx="12"
          cy="12"
          r="9"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray={`${ratio == null ? 22 : ratio * 100} 100`}
          className="stroke-muted-foreground"
        />
      </svg>
      <span
        className="min-w-0 truncate text-muted-foreground tabular-nums"
        title={label}
      >
        {label}
      </span>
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
        <fieldset
          key={unit.mediaId}
          className="flex min-w-0 flex-wrap items-center gap-1"
        >
          {redoIndexes.length > 1 && (
            <legend className="text-xs text-muted-foreground">
              <Trans>第 {number} 段</Trans>
            </legend>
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
        </fieldset>
      );
    });
}

function versionTime(createdAt: string, locale: string): string | null {
  const seconds = Number(createdAt);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return new Intl.DateTimeFormat(locale, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(seconds * 1000));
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
      <DropdownMenuContent className="data-[slot=dropdown-menu-content]:min-w-48">
        {audio.versions?.map((run) => {
          const time = versionTime(run.createdAt, i18n.locale);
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
  onStart,
  onLocate,
}: {
  audio: ChapterAudio;
  onStart: (restart?: boolean) => void;
  onLocate: (range: { start: number; end: number }) => void;
}): Recovery {
  const { t } = useLingui();
  const status = audio.status;
  const run = status?.run;
  const unavailable = audio.restartRequired;
  const pending = audio.starting || audio.preflight !== "ready";
  if (run && !chapterAudioActive(run.status) && run.status !== "succeeded") {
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
      action: (
        <Button
          size="sm"
          data-action="chapter-audio-primary"
          disabled={pending}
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
        render={<Button size="sm" variant="ghost" className="min-w-0" />}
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
  queueWorkspace,
  player,
  open,
  narratorSelected,
  analysisReady,
  settingsFailed,
  settingsOpen,
  onOptions,
  onStart,
  onCheck,
  checkOpen,
  onListen,
  listenDisabled,
  onLocate,
  onReturn,
}: {
  audio: ChapterAudio;
  chapterId: string;
  onViewRun: (run: ChapterAudioRunView) => void;
  nextAction?: React.ReactNode;
  queueWorkspace?: QueueWorkspace;
  player: ChapterPlayerSession;
  open: boolean;
  narratorSelected: boolean;
  analysisReady: boolean;
  settingsFailed?: boolean;
  settingsOpen?: boolean;
  onOptions: () => void;
  onStart: (restart?: boolean) => void;
  onCheck?: (trigger: HTMLButtonElement) => void;
  checkOpen?: boolean;
  onListen?: () => void;
  listenDisabled?: boolean;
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
  const recovery = useGenerationRecovery({ audio, onStart, onLocate });
  const elsewhere = state.target && state.target.runId !== status?.run.id;
  const target = state.target;
  const controlsActive =
    state.active && (!viewing || target?.runId === current?.run.id);
  const toggleLabel = open ? t`收起轨道` : t`更多播放与制作操作`;
  let idleLabel = t`暂无音频`;
  if (!audio.desktop) idleLabel = t`请在桌面应用中制作音频`;
  else if (audio.readState === "loading") idleLabel = t`正在读取章节音频…`;
  else if (audio.checking) idleLabel = t`正在检查制作条件`;
  else if (audio.preflight === "failed") idleLabel = t`生成前检查失败`;
  else if (audio.readState === "failed") idleLabel = t`章节音频读取失败`;
  const needsNarrator = audio.mode === "narrator" && !narratorSelected;
  const needsAnalysis = audio.mode === "multi_role" && !analysisReady;
  const queue = usePlaybackQueue(player, queueWorkspace);
  const preview = useMemo(() => playablePreview(current), [current]);
  const retry =
    state.failed &&
    state.gapIndex == null &&
    (!viewing || target?.runId === current?.run.id);
  const sessionClock = controlsActive || retry;
  const playbackNotice = retry
    ? t`播放失败`
    : state.gapIndex == null && queue.rowError?.message;
  const duration = sessionClock ? state.duration : (preview?.duration ?? 0);
  const seekable =
    sessionClock ||
    (!player.continuousControl &&
      state.gapIndex == null &&
      !state.finishedChapter);
  const activeHere =
    active?.chapterId === chapterId && active.mode === audio.mode;
  const narrator = usePrepareNarrator({
    projectId: audio.projectId,
    chapterId,
    scope:
      audio.desktop && audio.mode === "narrator" && !status
        ? JSON.stringify([audio.projectId, chapterId, audio.device])
        : null,
    device: audio.device,
    ready: audio.preflight === "ready",
    blocked: audio.preflight === "blocked" || audio.preflight === "failed",
    hasVoice: narratorSelected,
    onListen: () => onStart(),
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
    const follow =
      !viewing &&
      !pending &&
      current.run.id === status?.run.id &&
      hasCompleteAudio(current);
    void player.start(preview.index, current, {
      follow,
      continueBook: follow,
      pausedAt,
    });
  }

  let previewLabel = t`试听已生成片段`;
  if (viewing) previewLabel = t`播放此版本`;
  else if (pending && current) previewLabel = t`播放当前版本`;
  else if (current?.run.id !== status?.run.id) previewLabel = t`播放旧版本`;
  else if (current && hasCompleteAudio(current)) previewLabel = t`播放整章`;

  let startLabel = t`生成本章音频`;
  if (needsNarrator) startLabel = t`选择旁白音色`;
  else if (needsAnalysis)
    startLabel = onListen ? t`多角色朗读` : t`制作本章音频`;
  else if (audio.mode === "narrator") startLabel = t`开始听`;
  const canPrepare =
    needsAnalysis ||
    audio.blockers?.some(({ kind }) =>
      [
        "missing_binding",
        "unassigned_attribution",
        "ambiguous_attribution",
        "unknown_attribution",
        "no_analysis",
        "analysis_invalid",
      ].includes(kind),
    );
  const canListen =
    audio.mode === "multi_role" &&
    !!onListen &&
    canPrepare &&
    !viewing &&
    !pending &&
    !status;
  if (canListen) startLabel = t`多角色朗读`;
  const needsPreparation = needsNarrator || needsAnalysis || canListen;
  const blockerCount = audio.blockers?.length ?? 0;
  const checkFailed = audio.preflight === "failed";
  const showCheck =
    !!onCheck && !activeHere && (blockerCount > 0 || checkFailed);
  const showNewVersion =
    !viewing &&
    !pending &&
    audio.restartRequired &&
    status?.run.status === "succeeded";
  const showStart =
    audio.desktop &&
    (!showCheck || canListen) &&
    !activeHere &&
    !viewing &&
    !pending &&
    (!status || showNewVersion) &&
    audio.readState === "ready";
  if (showNewVersion) startLabel = "";
  const missingVoices = audio.blockers?.every(
    ({ kind }) => kind === "missing_binding",
  );
  const checkSummary = missingVoices ? (
    <Plural
      value={blockerCount}
      one="# 个配音对象缺少音色"
      other="# 个配音对象缺少音色"
    />
  ) : (
    <Plural
      value={blockerCount}
      one="# 项生成条件待处理"
      other="# 项生成条件待处理"
    />
  );
  const showVersions =
    audio.desktop &&
    !!status &&
    ((audio.versions?.length ?? 0) > 1 || viewing || !!pending);
  const cancelActive = () => active && void audio.cancel(active.id);
  const viewActive = () => active && onViewRun(active);
  // 左区只放进度；右区和版本详情浮层各自渲染对应的操作。
  const progress = active && (
    <GenerationProgress
      run={active}
      elsewhere={!activeHere}
      controls={false}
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
  const progressControl = active && (
    <GenerationControl
      run={active}
      elsewhere={!activeHere}
      onCancel={cancelActive}
      onViewRun={viewActive}
    />
  );
  let summary: React.ReactNode = progress;
  if (!summary && !showCheck && !viewing && !pending) summary = recovery.status;
  if (
    !summary &&
    !showCheck &&
    !state.active &&
    current &&
    hasCompleteAudio(current) &&
    (audio.restartRequired || current.run.id !== status?.run.id)
  )
    summary = t`旧版音频`;
  // 当前章没有任何制作状态时仍给出一句可见说明，下一步由右区的主操作承担。
  if (!summary && !showCheck && !status && !audio.failure)
    summary = (
      <span
        role={audio.readState === "failed" ? "alert" : "status"}
        className="truncate"
      >
        {idleLabel}
      </span>
    );
  // 失败或中断后的继续、重试与定位只在章节状态下出现。
  const recoveryShown = !activeHere && !showCheck && !viewing && !pending;
  const details = useVersionDetails(audio, activeHere);
  // 任务操作与播放器工具图标之间用一条分隔线划界；只有工具图标时不画。
  const hasActions =
    (stoppedAtGap && !!gap?.action) ||
    buffering ||
    (!!elsewhere && state.active) ||
    !!details.label ||
    !!nextAction ||
    !!active ||
    !!narrator?.action ||
    (recoveryShown && !!(recovery.locate || recovery.action)) ||
    showCheck ||
    showStart ||
    (audio.desktop && audio.readState === "failed");

  return (
    <section
      aria-label={t`章节播放控制`}
      data-slot="chapter-playback-bar"
      className="@container/playback relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-2"
    >
      {seekable && duration > 0 && (
        <ChapterSeekBar
          key={sessionClock ? target?.runId : current?.run.id}
          time={sessionClock ? state.time : 0}
          duration={duration}
          onSeek={sessionClock ? player.seek : startCurrent}
        />
      )}
      {/* 左区只读：章名、就绪章数、制作状态与时间。可点击的控件都在右区。 */}
      <div
        data-slot="playback-status"
        className="mr-2 flex h-7 min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums @max-[480px]/playback:col-span-3"
      >
        <PlaybackQueueStatus queue={queue} />
        {narrator?.status}
        {showCheck && (
          <span role="status" className="flex min-w-0 items-center gap-1.5">
            <CircleAlertIcon
              aria-hidden="true"
              className="shrink-0 text-destructive"
            />
            <span className="truncate">
              {checkFailed ? t`生成前检查失败` : checkSummary}
            </span>
          </span>
        )}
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
        versionId={viewing ? (current?.run.id ?? null) : undefined}
        preview={
          preview ? { label: previewLabel, start: startCurrent } : undefined
        }
      />
      {/* 右区集中全部操作：随状态出现的上下文操作、次要入口、主操作，分隔线之后是锚定右缘的工具图标。 */}
      <div
        data-slot="playback-actions"
        className="@container/actions col-start-3 ml-2 flex min-w-0 flex-wrap items-center justify-end gap-1 py-1 [&>[data-action=chapter-audio-primary]]:h-auto [&>[data-action=chapter-audio-primary]]:min-h-7 [&>[data-action=chapter-audio-primary]]:max-w-full [&>[data-action=chapter-audio-primary]]:whitespace-normal"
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
        {narrator?.action}
        {recoveryShown && recovery.locate}
        {recoveryShown && recovery.action}
        {/* 次要入口：基准宽度为 0、按剩余空间生长，右区放不下时它先让位，不触发整行换行。 */}
        {showCheck && (
          <Button
            size="sm"
            variant="outline"
            className="max-w-max min-w-9 grow basis-0"
            data-action="chapter-audio-check"
            // 文字收起后可见标签不参与无障碍名称，名称固定写在按钮上。
            aria-label={checkFailed ? t`重新检查生成条件` : t`生成前检查`}
            aria-haspopup="dialog"
            aria-expanded={checkOpen}
            onClick={(event) => onCheck?.(event.currentTarget)}
          >
            <CircleAlertIcon aria-hidden="true" className="text-destructive" />
            {/* 英文文案约为中文两倍宽，右区更宽时就要收成图标，完整说明留在左区。 */}
            <span className="min-w-0 truncate @max-[300px]/actions:hidden @max-[390px]/actions:[&:lang(en)]:hidden">
              {checkFailed ? t`重新检查生成条件` : t`生成前检查`}
            </span>
          </Button>
        )}
        {showStart && (
          <Button
            size="sm"
            data-action="chapter-audio-primary"
            disabled={
              !!audio.active ||
              audio.starting ||
              ((canListen || needsAnalysis) && onListen && listenDisabled) ||
              (!needsPreparation && audio.preflight !== "ready")
            }
            onClick={
              needsNarrator
                ? onOptions
                : canListen || needsAnalysis
                  ? (onListen ?? onOptions)
                  : () => onStart(showNewVersion)
            }
          >
            {showNewVersion ? <RedoLabel redo={audio.redo} /> : startLabel}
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
          <PlaybackQueue queue={queue} />
          {audio.desktop && (
            <AudioIconButton
              icon={settingsFailed ? CircleAlertIcon : HeadphonesIcon}
              action="book-audio-settings"
              expanded={settingsOpen}
              label={
                settingsFailed
                  ? t`无法读取或保存本书的音频设置。`
                  : t`本书音频设置`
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
