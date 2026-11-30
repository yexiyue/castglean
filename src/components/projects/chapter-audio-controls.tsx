import type { QueueWorkspace } from "./playback-queue-production";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import { cn } from "cn";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  CircleAlertIcon,
  HeadphonesIcon,
  HistoryIcon,
  LocateFixedIcon,
  type LucideIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquareIcon,
  StepBackIcon,
  StepForwardIcon,
} from "lucide-react";
import { type Ref, useEffect, useRef, useState } from "react";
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
import type { ChapterAudio } from "@/hooks/use-chapter-audio";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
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
  versionRole,
} from "@/lib/chapter-audio";
import { ChapterPlaybackClock } from "./chapter-playback-bar";
import { PlaybackQueue } from "./playback-queue";
import { PrepareNarrator } from "./prepare-narrator";

function ChapterPlaybackGap({
  player,
  run,
  gapIndex,
  stoppedAfter,
  onStarted,
}: {
  player: ChapterPlayerSession;
  run: ChapterAudioStatusView;
  gapIndex: number;
  stoppedAfter: number;
  onStarted: () => void;
}) {
  const { t } = useLingui();
  const button = useRef<HTMLButtonElement>(null);
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [checked, setChecked] = useState<{
    mediaId: string;
    attempt: number;
    playable: boolean;
  }>();
  const { id: runId, projectId } = run.run;
  const mediaId = run.units.find(
    (unit) => unit.index === gapIndex && unit.status === "done",
  )?.mediaId;
  useEffect(() => {
    if (!mediaId) return;
    let live = true;
    const finish = (playable: boolean) => {
      if (live) setChecked({ mediaId, attempt, playable });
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
  const checkedMedia = checked?.mediaId === mediaId ? checked : undefined;
  const checking = checkedMedia?.attempt !== attempt;
  const playable = checkedMedia?.playable;
  const reason = t`已播到第 ${stoppedAfter} 段末尾`;
  const failed = playable === false || player.state.failed;
  const failure = t`无法继续播放，请重试。`;
  const busy = checking || starting || player.state.active;

  async function resume() {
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

  if (playable === undefined)
    return (
      <span role="status" className="ml-auto min-w-0 truncate" title={reason}>
        {reason}
      </span>
    );

  return (
    <div className="ml-auto flex min-w-0 items-center">
      {failed && (
        <span role="alert" className="sr-only">
          {failure}
        </span>
      )}
      <Button
        ref={button}
        size="xs"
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
  );
}

function AudioIconButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  primary,
  buttonRef,
  action,
}: {
  action?: string;
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            ref={buttonRef}
            data-action={action}
            size={primary ? "icon" : "icon-sm"}
            variant={primary ? "default" : "ghost"}
            className={primary ? "rounded-full" : undefined}
            aria-label={label}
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

function ChapterTransport({
  player,
  current,
  currentRunId,
  viewing,
  pending,
  primaryButton,
}: {
  player: ChapterPlayerSession;
  current: ChapterAudioStatusView | null;
  currentRunId?: string;
  viewing: boolean;
  pending: boolean;
  primaryButton: Ref<HTMLButtonElement>;
}) {
  const { t } = useLingui();
  const first = current?.units.find((unit) => unit.mediaId);
  const { state } = player;
  const target = state.target;
  const controlsActive =
    state.active && (!viewing || target?.runId === current?.run.id);
  const continuous = viewing ? undefined : player.continuousControl;
  const controlsPlaying = continuous ? !continuous.paused : controlsActive && state.playing;
  const canControl = !!continuous || controlsActive || !!first;
  let playbackLabel = t`试听已生成片段`;
  if (controlsPlaying) playbackLabel = t`暂停`;
  else if (continuous || controlsActive) playbackLabel = t`继续播放`;
  else if (viewing) playbackLabel = t`播放此版本`;
  else if (pending && current) playbackLabel = t`播放当前版本`;
  else if (current?.run.id !== currentRunId) playbackLabel = t`播放旧版本`;
  else if (current && hasCompleteAudio(current)) playbackLabel = t`播放整章`;

  return (
    <div
      className={cn(
        "col-start-2 flex h-11 shrink-0 items-center gap-1",
        !canControl && "invisible",
      )}
    >
      <AudioIconButton
        icon={SkipBackIcon}
        label={t`回到播放起点`}
        disabled={!controlsActive}
        onClick={() => player.jump("first")}
      />
      <AudioIconButton
        icon={StepBackIcon}
        label={t`上一片段`}
        disabled={!controlsActive || state.unit?.index === state.fromIndex}
        onClick={() => player.jump("previous")}
      />
      <AudioIconButton
        primary
        buttonRef={primaryButton}
        icon={controlsPlaying ? PauseIcon : PlayIcon}
        label={playbackLabel}
        disabled={!canControl}
        onClick={() => {
          if (continuous) continuous.toggle();
          else if (controlsActive) player.toggle();
          else if (first && current) {
            const follow = !viewing && !pending && current.run.id === currentRunId && hasCompleteAudio(current);
            void player.start(first.index, current, {follow, continueBook: follow});
          }
        }}
      />
      <AudioIconButton
        icon={StepForwardIcon}
        label={t`下一片段`}
        disabled={!controlsActive || state.unit?.index === state.toIndex}
        onClick={() => player.jump("next")}
      />
      <AudioIconButton
        icon={SkipForwardIcon}
        label={t`跳到末段`}
        disabled={!controlsActive}
        onClick={() => player.jump("last")}
      />
    </div>
  );
}

function GenerationProgress({
  run,
  elsewhere,
  onCancel,
  onViewRun,
}: {
  run: ChapterAudioRunView;
  elsewhere: boolean;
  onCancel: () => void;
  onViewRun: () => void;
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
        className="min-w-0 truncate font-medium text-foreground"
        title={label}
      >
        {label}
      </span>
      {elsewhere && (
        <span className="min-w-0 truncate" title={run.chapterTitle}>
          {run.chapterTitle}
        </span>
      )}
      {elsewhere ? (
        <Button variant="ghost" size="xs" onClick={onViewRun}>{t`查看`}</Button>
      ) : (
        !cancelling && (
          <AudioIconButton
            icon={SquareIcon}
            label={t`停止生成`}
            onClick={onCancel}
          />
        )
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
    <div
      data-slot="chapter-audio-pending"
      className="flex min-w-0 flex-wrap items-center gap-1"
    >
      <span className="w-full">
        <Plural
          value={pending.run.redoIndexes.length}
          one="已重录 # 段，等待决定"
          other="已重录 # 段，等待决定"
        />
      </span>
      {original && originalUnit && (
        <Button
          size="xs"
          variant="ghost"
          onClick={() =>
            void player.start(originalUnit.index, original, { clipOnly: true })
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
      <Button
        size="xs"
        data-action="chapter-audio-adopt"
        disabled={audio.deciding}
        onClick={() => void audio.decide(pending.run.id, "adopt")}
      >
        <Trans>采用</Trans>
      </Button>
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
                {!!run.models?.length && (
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

function useGenerationRecovery({
  audio,
  onStart,
  onLocate,
}: {
  audio: ChapterAudio;
  onStart: (restart?: boolean) => void;
  onLocate: (range: { start: number; end: number }) => void;
}) {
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
    let message = t`${run.completedUnits}/${run.unitCount}`;
    if (unavailable) message = t`原文范围、声音或合成设置已变更`;
    else if (audio.failure === "busy") message = t`引擎正在忙`;
    else if (audio.failure === "failed") message = t`未能开始生成`;
    else if (failed) message = (run.error && reasons[run.error]) || t`生成失败`;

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
      status:
        failed && failedUnit && !unavailable ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => onLocate(failedUnit.range)}
            className="max-w-full"
            title={message}
          >
            <span className="truncate">
              <Trans>第 {failedUnit.index + 1} 段失败</Trans>
            </span>
          </Button>
        ) : (
          <span className="truncate" title={message}>
            {message}
          </span>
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

function VersionDetails({
  audio,
  chapterId,
  player,
  activeHere,
  progress,
  nextAction,
  summary,
}: {
  audio: ChapterAudio;
  chapterId: string;
  player: ChapterPlayerSession;
  activeHere: boolean;
  progress: React.ReactNode;
  nextAction: React.ReactNode;
  summary: React.ReactNode;
}) {
  const { t } = useLingui();
  const { status, active, pending, viewing } = audio;
  const droppedPauses = viewing ? 0 : (status?.run.droppedPauses ?? 0);
  const pendingDecision = pending && !activeHere;
  const history = viewing && status && !pending;
  let detailsLabel: string | null = null;
  if (pendingDecision) detailsLabel = t`待采用`;
  else if (history) {
    detailsLabel =
      status.run.adoption === "adopted"
        ? t`当前版本`
        : t({
            message: "历史版本",
            comment:
              "Playback bar button for actions on the version currently being viewed.",
          });
  } else if (!active && droppedPauses > 0) {
    detailsLabel = t({
      message: "停顿变更",
      comment:
        "Playback bar summary for pauses that could not carry over to a new audio version.",
    });
  }

  return (
    <>
      {detailsLabel ? (
        <Popover key={`${chapterId}:${audio.mode}:${detailsLabel}`}>
          <PopoverTrigger
            render={
              <Button
                size="xs"
                variant="ghost"
                className="max-w-full min-w-0"
              />
            }
          >
            <span className="truncate">{detailsLabel}</span>
            <ChevronUpIcon />
          </PopoverTrigger>
          <PopoverContent side="top" align="start">
            <PopoverTitle className="sr-only">{detailsLabel}</PopoverTitle>
            {pendingDecision && (
              <PendingDecision
                audio={audio}
                pending={pending}
                player={player}
              />
            )}
            {history && (
              <HistoryView
                audio={audio}
                status={status}
                onAdopt={() => void audio.decide(status.run.id, "adopt")}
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
      ) : (
        <>
          <div className="min-w-0 truncate">{summary}</div>
          {active && nextAction}
        </>
      )}
      {pendingDecision && (
        <span role="status" className="sr-only">{t`待采用`}</span>
      )}
    </>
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
      item.run.projectId === state.target?.projectId &&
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
  const duration = controlsActive
    ? state.duration
    : current?.run.finalDurationMs == null
      ? 0
      : (current.run.finalDurationMs +
          current.arrangement.pauses.reduce(
            (ms, pause) => ms + pause.durationMs,
            0,
          )) /
        1000;
  let startLabel = t`生成本章音频`;
  if (needsNarrator) startLabel = t`选择旁白音色`;
  else if (needsAnalysis)
    startLabel = onListen ? t`多角色朗读` : t`制作本章音频`;
  else if (audio.mode === "narrator") startLabel = t`开始听`;
  const canPrepare = needsAnalysis || audio.blockers?.some(({kind}) =>
    ["missing_binding","unassigned_attribution","ambiguous_attribution","unknown_attribution","no_analysis","analysis_invalid"].includes(kind));
  const canListen = audio.mode === "multi_role" && !!onListen && canPrepare && !viewing && !pending && !status;
  if (canListen) startLabel = t`多角色朗读`;
  const needsPreparation = needsNarrator || needsAnalysis || canListen;
  const activeHere =
    active?.chapterId === chapterId && active.mode === audio.mode;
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
  const progress = active && (
    <GenerationProgress
      run={active}
      elsewhere={!activeHere}
      onCancel={() => void audio.cancel(active.id)}
      onViewRun={() => onViewRun(active)}
    />
  );
  let summary: React.ReactNode = progress || nextAction;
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
  if (
    !summary &&
    !showCheck &&
    (!showStart || audio.checking) &&
    !status &&
    !audio.failure
  )
    summary = (
      <span
        role={audio.readState === "failed" ? "alert" : "status"}
        className="truncate"
      >
        {idleLabel}
      </span>
    );

  return (
    <section
      aria-label={t`章节播放控制`}
      data-slot="chapter-playback-bar"
      className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center px-2"
    >
      <div className="mr-2 flex h-7 min-w-0 items-center gap-1 text-xs text-muted-foreground tabular-nums group-data-[compact-playback]/workspace:col-span-3">
        <PlaybackQueue player={player} workspace={queueWorkspace} />
        {audio.desktop && audio.mode === "narrator" && !status && (
          <PrepareNarrator
            key={JSON.stringify([chapterId, audio.device])}
            device={audio.device}
            ready={audio.preflight === "ready"}
            blocked={
              audio.preflight === "blocked" || audio.preflight === "failed"
            }
            hasVoice={narratorSelected}
            onListen={() => onStart()}
          />
        )}
        {showCheck && (
          <Button
            size="xs"
            variant="outline"
            className="min-w-7 shrink"
            data-action="chapter-audio-primary"
            aria-haspopup="dialog"
            aria-expanded={checkOpen}
            onClick={(event) => onCheck?.(event.currentTarget)}
          >
            <CircleAlertIcon aria-hidden="true" className="text-destructive" />
            <span className="truncate">
              {checkFailed ? t`重新检查生成条件` : checkSummary}
            </span>
          </Button>
        )}
        <VersionDetails
          audio={audio}
          chapterId={chapterId}
          player={player}
          activeHere={activeHere}
          progress={progress}
          nextAction={nextAction}
          summary={summary}
        />
        {state.bufferIntent != null ? (
          <Button size="xs" variant="ghost" onClick={player.stop}>
            <Trans>正在缓冲 · 停止</Trans>
          </Button>
        ) : gapRun &&
          state.gapIndex != null &&
          state.stoppedAfterIndex != null ? (
          <ChapterPlaybackGap
            key={`${gapRun.run.id}:${state.gapIndex}`}
            player={player}
            run={gapRun}
            gapIndex={state.gapIndex}
            stoppedAfter={state.stoppedAfterIndex + 1}
            onStarted={() =>
              primaryButton.current?.focus({ preventScroll: true })
            }
          />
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
                clock={controlsActive ? state.clock : "chapter"}
              />
            </span>
          )
        )}
      </div>
      <ChapterTransport
        player={player}
        current={current}
        currentRunId={status?.run.id}
        viewing={viewing}
        pending={!!pending}
        primaryButton={primaryButton}
      />
      <div className="col-start-3 ml-2 flex min-w-0 flex-wrap items-center justify-end gap-1 py-1 [&>[data-action=chapter-audio-primary]]:h-auto [&>[data-action=chapter-audio-primary]]:min-h-7 [&>[data-action=chapter-audio-primary]]:max-w-full [&>[data-action=chapter-audio-primary]]:whitespace-normal">
        {elsewhere && state.active && (
          <AudioIconButton
            icon={LocateFixedIcon}
            label={t`返回播放位置`}
            disabled={!state.unit}
            onClick={onReturn}
          />
        )}
        {audio.desktop && (
          <AudioIconButton
            icon={HeadphonesIcon}
            action="book-audio-settings"
            label={t`本书音频设置`}
            onClick={onOptions}
          />
        )}
        {!activeHere && !showCheck && !viewing && !pending && recovery.action}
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
                      data-action="toggle-clip-track"
                      aria-label={toggleLabel}
                    />
                  }
                />
              }
            >
              {open ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </TooltipTrigger>
            <TooltipContent>{toggleLabel}</TooltipContent>
          </Tooltip>
        )}
      </div>
    </section>
  );
}
