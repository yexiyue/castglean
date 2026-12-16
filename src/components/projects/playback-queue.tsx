import { Trans, useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { AppState } from "@/components/app-state";
import {
  ListMusicIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeIcon,
} from "@/components/icons";
import {
  BatchCount,
  BatchSummary,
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
import type { PlaybackQueueState } from "@/hooks/use-playback-queue";
import { listeningStage } from "@/lib/listening-status";
import { cn } from "@/lib/utils";
import { QueueProduction } from "./playback-queue-production";

declare module "@tanstack/react-router" {
  interface HistoryState {
    listeningAnalysis?: {
      projectId: string;
      batchId: string;
      requestId: string;
    };
  }
}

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
    if (selected && chapters)
      list.current
        ?.querySelector(`[data-chapter-id="${CSS.escape(selected)}"]`)
        ?.scrollIntoView({ block: "nearest" });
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
              <li key={row} className="flex min-h-9 items-center gap-2 px-2">
                <Skeleton className="size-3.5 shrink-0" />
                <Skeleton className="h-4 w-36" />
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
              className="group/row flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => void choose(chapter.id)}
            >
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
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  current && "font-medium",
                )}
              >
                {chapter.title}
              </span>
              {item && batch && (
                <span
                  className={cn(
                    "shrink-0 text-xs text-muted-foreground",
                    item.stage === "failed" && "text-destructive",
                  )}
                >
                  {listeningStage(item, batch.status, i18n)}
                </span>
              )}
            </PlainButton>
            {rowError?.id === chapter.id && (
              <p
                role="status"
                className="pr-2 pb-2 pl-7.5 text-xs text-muted-foreground"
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

/** 左区只读状态：播放会话指向的章名与批次就绪章数。浮层打开时就绪章数只在浮层里显示。 */
export function PlaybackQueueStatus({ queue }: { queue: PlaybackQueueState }) {
  const { t, i18n } = useLingui();
  const { projectId, batch, open, waiting, target, waitingControl } = queue;
  if (!projectId) return null;
  const chapterTitle = waiting?.title ?? target?.chapterTitle;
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
        <span role="status" className="min-w-0 truncate">
          {waitLabel()}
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
  const router = useRouter();
  const panel = useRef<HTMLDivElement>(null);
  const openingAnalysis = useRef(false);
  const { projectId, batch, failed, refresh, open, setOpen, workspace } = queue;
  if (!projectId) return null;
  function viewAnalysis(projectId: string, batchId: string) {
    const destination = {
      to: "/project/$id",
      params: { id: projectId },
      search: { section: "chapters" },
    } as const;
    const location = router.state.location;
    const sameReader =
      location.pathname === router.buildLocation(destination).pathname &&
      (location.search.section ?? "chapters") === "chapters";
    openingAnalysis.current = sameReader;
    setOpen(false);
    void router.navigate({
      ...destination,
      replace: sameReader,
      resetScroll: !sameReader,
      state: (previous) => ({
        ...previous,
        listeningAnalysis: {
          projectId,
          batchId,
          requestId: crypto.randomUUID(),
        },
      }),
    });
  }
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) openingAnalysis.current = false;
        setOpen(next);
      }}
    >
      <Tooltip>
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
        finalFocus={() => !openingAnalysis.current}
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
        className="max-h-[min(28rem,var(--available-height,65vh))] w-92 max-w-[calc(100vw-1rem)] gap-0 p-0"
      >
        <PopoverTitle className="sr-only">
          <Trans>播放列表</Trans>
        </PopoverTitle>
        {open && <QueueChapters queue={queue} />}
        {progress && (
          <div className="flex items-center gap-2 border-t px-3.5 py-2 text-xs text-muted-foreground tabular-nums">
            {progress}
          </div>
        )}
        {batch && (
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t px-3.5 py-2">
            <BatchSummary batch={batch} />
            {batch.settingsSaveFailed && (
              <p role="status" className="text-xs text-muted-foreground">
                <Trans>已按多角色收听，本书的默认朗读方式未能保存。</Trans>
              </p>
            )}
            {Object.keys(batch.analysisJobs).length > 0 && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => viewAnalysis(batch.projectId, batch.id)}
              >
                <Trans comment="Opens the continuous listening batch's speaker analysis in the project assistant">
                  查看分析
                </Trans>
              </Button>
            )}
          </div>
        )}
        {failed && (
          <Button size="xs" variant="ghost" onClick={() => void refresh()}>
            <Trans>重读章节进度</Trans>
          </Button>
        )}
        {workspace && (
          <QueueProduction
            key={workspace.chapterId}
            workspace={workspace}
            batch={batch}
            refresh={refresh}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
