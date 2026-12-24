import { Trans, useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef } from "react";
import { AppState } from "@/components/app-state";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import {
  ListMusicIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeIcon,
} from "@/components/icons";
import {
  activeAnalysisJob,
  BatchCount,
} from "@/components/listening/batch-progress";
import { ListResults } from "@/components/resource-list";
import { Button, PlainButton } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useAnalysisProgress } from "@/hooks/use-analysis-progress";
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import type { RunStatus } from "@/lib/bindings";
import { analysisTaskLabel, listeningStage } from "@/lib/listening-status";
import { cn } from "@/lib/utils";
import { QueueProduction } from "./playback-queue-production";

export function ChapterSkipButton({
  queue,
  direction,
}: {
  queue: PlaybackQueueState;
  direction: "previous" | "next";
}) {
  const { t } = useLingui();
  const chapter = queue[direction];
  const issue =
    chapter && queue.rowError?.id === chapter.id
      ? queue.rowError.message
      : undefined;
  const previous = direction === "previous";
  const label = previous ? t`播放上一章` : t`播放下一章`;
  const Icon = previous ? SkipBackIcon : SkipForwardIcon;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground hover:text-foreground"
            aria-label={label}
            aria-description={issue}
            disabled={!chapter}
            onClick={() => chapter && void queue.choose(chapter.id)}
          />
        }
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent>
        {issue ?? (chapter ? `${label} · ${chapter.title}` : label)}
      </TooltipContent>
    </Tooltip>
  );
}

function QueueChapters({ queue }: { queue: PlaybackQueueState }) {
  const { chapters, rowError, choose, loadFailed, batch } = queue;
  const { t, i18n } = useLingui();
  const list = useRef<HTMLOListElement>(null);
  const selected = rowError?.id ?? queue.selected;
  useEffect(() => {
    const container = list.current;
    if (!selected || !chapters || !container) return;
    const target = container.querySelector<HTMLElement>(
      `[data-chapter-id="${CSS.escape(selected)}"]`,
    );
    if (!target) return;
    const containerRect = container.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    if (targetRect.top < containerRect.top) {
      container.scrollTop -= containerRect.top - targetRect.top;
    } else if (targetRect.bottom > containerRect.bottom) {
      container.scrollTop += targetRect.bottom - containerRect.bottom;
    }
  }, [selected, chapters]);
  if (!chapters?.length)
    return (
      <ListResults
        className="min-h-36"
        loadingLabel={!chapters && !loadFailed ? t`正在读取章节` : undefined}
      >
        {loadFailed ? (
          <AppState
            kind="error"
            compact
            title={<Trans>无法读取播放章节</Trans>}
            actions={
              <Button size="xs" variant="ghost" onClick={queue.retry}>
                <Trans>重新读取章节</Trans>
              </Button>
            }
          />
        ) : chapters ? (
          <AppState compact title={<Trans>暂无章节</Trans>} />
        ) : (
          <ol className="px-1.5 py-1">
            {[1, 2, 3, 4].map((row) => (
              <li
                key={row}
                className="flex min-h-9 items-center justify-between gap-2 px-2"
              >
                <Skeleton className="h-4 w-36" />
                <Skeleton className="size-3.5 shrink-0" />
              </li>
            ))}
          </ol>
        )}
      </ListResults>
    );

  const progress =
    batch && (batch.ready < batch.total || batch.total < chapters.length)
      ? batch
      : null;
  const stages = new Map(progress?.chapters.map((c) => [c.chapterId, c]));
  return (
    <ol
      aria-label={t`播放章节`}
      ref={list}
      className="min-h-0 overflow-y-auto overscroll-contain px-1.5 py-1"
    >
      {chapters.map((chapter) => {
        const current = queue.target?.chapterId === chapter.id;
        const item = stages.get(chapter.id);
        const analysisJob = batch ? activeAnalysisJob(batch, item) : undefined;
        return (
          <li
            key={chapter.id}
            className={cn("rounded-md", current && "bg-playback/10")}
          >
            <PlainButton
              type="button"
              data-chapter-id={chapter.id}
              aria-current={current || undefined}
              title={chapter.title}
              className="group/row flex min-h-9 w-full items-center gap-2 rounded-md px-2 py-1 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => void choose(chapter.id)}
            >
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  current && "font-medium",
                )}
              >
                {chapter.title}
              </span>
              {item && batch && !analysisJob && (
                <span
                  className={cn(
                    "max-w-1/2 shrink-0 text-right text-xs wrap-anywhere text-muted-foreground",
                    item.stage === "failed" && "text-destructive",
                  )}
                >
                  {listeningStage(item, batch.status, i18n)}
                </span>
              )}
              {current ? (
                <VolumeIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-playback"
                />
              ) : (
                <PlayIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100"
                />
              )}
            </PlainButton>
            {analysisJob && (
              <div className="px-2 pb-2">
                <ChapterAnalysisTask
                  key={analysisJob.id}
                  jobId={analysisJob.id}
                  status={analysisJob.status}
                  chapterTitle={chapter.title}
                />
              </div>
            )}
            {rowError?.id === chapter.id && (
              <p
                role="status"
                className="px-2 pb-2 text-xs text-muted-foreground"
              >
                {rowError.message}
              </p>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function WaitingAnalysisLabel({
  jobId,
  status,
}: {
  jobId: string;
  status: RunStatus;
}) {
  const { i18n } = useLingui();
  const active = status === "running" || status === "cancelling";
  const target = useMemo(
    () => (active ? { type: "job" as const, id: jobId } : null),
    [active, jobId],
  );
  const { progress, readFailed } = useAnalysisProgress(target, active);
  const label = analysisTaskLabel(status, progress, readFailed, i18n);
  if (
    status === "running" &&
    !readFailed &&
    progress?.agent &&
    progress.total > 0 &&
    progress.completed < progress.total
  ) {
    return `${label} ${progress.completed}/${progress.total}`;
  }
  return label;
}

/** 左区只读状态：播放会话指向的章名与批次就绪章数。浮层打开时就绪章数只在浮层里显示。 */
export function PlaybackQueueStatus({ queue }: { queue: PlaybackQueueState }) {
  const { t, i18n } = useLingui();
  const { projectId, batch, open, waiting, target, waitingControl } = queue;
  if (!projectId) return null;
  const chapterTitle = waiting?.title ?? target?.chapterTitle;
  const waitingAnalysisJob =
    waitingControl &&
    !waitingControl.mediaFailed &&
    !queue.failed &&
    !waitingControl.paused &&
    batch &&
    waiting
      ? activeAnalysisJob(batch, waiting)
      : undefined;
  function waitLabel() {
    if (waitingControl?.mediaFailed) return t`未能读取章节音频，请重试`;
    if (queue.failed) return t`无法更新收听进度`;
    if (waitingControl?.paused) return t`自动开播已暂停`;
    if (!waiting || !batch) return null;
    if (waiting.stage === "generating") return t`正在准备首段`;
    return listeningStage(waiting, batch.status, i18n);
  }
  return (
    <>
      {chapterTitle && (
        <span
          className="min-w-0 truncate font-medium text-foreground"
          title={chapterTitle}
        >
          {chapterTitle}
        </span>
      )}
      {waitingControl && (
        <span role="status" className="min-w-0 truncate tabular-nums">
          {waitingAnalysisJob ? (
            <WaitingAnalysisLabel
              key={waitingAnalysisJob.id}
              jobId={waitingAnalysisJob.id}
              status={waitingAnalysisJob.status}
            />
          ) : (
            waitLabel()
          )}
        </span>
      )}
      {batch && batch.total > 1 && batch.ready < batch.total && !open && (
        <span className="shrink-0 tabular-nums">
          <BatchCount batch={batch} />
        </span>
      )}
    </>
  );
}

/** 右区的播放列表入口。章名与就绪章数在左区只读显示，这里只负责打开浮层。 */
export function PlaybackQueue({
  queue,
  progress,
}: {
  queue: PlaybackQueueState;
  progress?: React.ReactNode;
}) {
  const { t } = useLingui();
  const panel = useRef<HTMLDivElement>(null);
  const returningFocus = useRef(false);
  const { projectId, open, setOpen, workspace } = queue;
  if (!projectId) return null;
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        returningFocus.current = !next && details.reason === "escape-key";
        setOpen(next);
      }}
    >
      <Tooltip
        disabled={open}
        onOpenChange={(next, details) => {
          // Returning focus after Escape must not create another layer to dismiss.
          if (
            next &&
            returningFocus.current &&
            details.reason === "trigger-focus"
          ) {
            details.cancel();
          }
          if (next) returningFocus.current = false;
        }}
      >
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="text-muted-foreground hover:text-foreground"
                  data-action="playback-queue"
                  aria-label={t`播放列表`}
                />
              }
            />
          }
        >
          <ListMusicIcon />
        </TooltipTrigger>
        <TooltipContent>
          <Trans>播放列表</Trans>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        ref={panel}
        initialFocus={(type) =>
          type === "keyboard"
            ? (panel.current?.querySelector<HTMLButtonElement>(
                "button[aria-current=true]",
              ) ?? true)
            : panel.current
        }
        data-slot="playback-queue-panel"
        side="top"
        align="end"
        sideOffset={8}
        className="max-h-[min(28rem,var(--available-height,65vh))] w-92 max-w-[calc(100vw-1rem)] gap-0 overflow-hidden p-0"
      >
        <PopoverTitle className="shrink-0 border-b px-3.5 py-2 text-xs font-medium text-muted-foreground">
          <Trans>播放列表</Trans>
        </PopoverTitle>
        {open && <QueueChapters queue={queue} />}
        {progress && (
          <div className="flex items-center gap-2 border-t px-3.5 py-2 text-xs text-muted-foreground tabular-nums">
            {progress}
          </div>
        )}
        <QueueProduction key={workspace?.chapterId} queue={queue} />
      </PopoverContent>
    </Popover>
  );
}
