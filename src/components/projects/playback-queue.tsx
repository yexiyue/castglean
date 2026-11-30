import { Trans, useLingui } from "@lingui/react/macro";
import { ListMusicIcon, PlayIcon, Volume2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  BatchSummary,
  useChapterStageLabel,
} from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import {
  type ListeningBatch_Serialize as Batch,
  commands,
} from "@/lib/bindings";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import { chapterPlaybackIntent } from "@/lib/chapter-playback";
import { cn } from "@/lib/utils";
import {
  QueueProduction,
  type QueueWorkspace,
} from "./playback-queue-production";

type Chapters = QueueWorkspace["chapters"];

function QueueChapters({
  projectId,
  workspace,
  batch,
  player,
}: {
  projectId: string;
  workspace?: QueueWorkspace;
  batch: Batch | null;
  player: ChapterPlayerSession;
}) {
  const { t } = useLingui();
  const stageLabel = useChapterStageLabel();
  const target = player.state.target;
  const provided = workspace?.chapters;
  const [directory, setDirectory] = useState<Chapters>();
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [rowError, setRowError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const request = useRef(0);
  const list = useRef<HTMLOListElement>(null);
  const chapters = provided ?? directory;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retrying reads the current book again.
  useEffect(() => {
    if (provided) return;
    let live = true;
    void commands
      .localProjectSnapshot(projectId)
      .then((book) => {
        if (live) setDirectory(book.chapters);
      })
      .catch(() => {
        if (live) setLoadFailed(true);
      });
    return () => {
      live = false;
    };
  }, [projectId, provided, attempt]);
  useEffect(
    () => () => {
      request.current++;
    },
    [],
  );
  const selected = target?.chapterId ?? workspace?.chapterId;
  useEffect(() => {
    if (selected && chapters)
      list.current
        ?.querySelector(`[data-chapter-id="${CSS.escape(selected)}"]`)
        ?.scrollIntoView({ block: "nearest" });
  }, [selected, chapters]);
  if (!chapters)
    return loadFailed ? (
      <Button
        size="xs"
        variant="ghost"
        onClick={() => {
          setLoadFailed(false);
          setAttempt((n) => n + 1);
        }}
      >
        <Trans>重新读取章节</Trans>
      </Button>
    ) : (
      <p role="status" className="px-3.5 py-2 text-xs">
        <Trans>正在读取章节</Trans>
      </p>
    );

  async function choose(id: string) {
    const seq = ++request.current;
    const intent = chapterPlaybackIntent();
    const allowed = () =>
      request.current === seq && chapterPlaybackIntent() === intent;
    setRowError(null);
    if (target?.chapterId === id) return;
    const mode = target?.mode ?? workspace?.mode ?? batch?.mode;
    if (!mode) return;
    const index = batch?.chapters.findIndex((c) => c.chapterId === id) ?? -1;
    const item = batch?.chapters[index];
    const batchRun =
      batch?.mode === mode &&
      item?.stage !== "failed" &&
      (batch.status === "running" ||
        player.continuousControl?.batchId === batch.id) &&
      player.playBatchChapter
        ? item?.runId
        : null;
    try {
      const audio = await commands.chapterAudioStatus(
        projectId,
        id,
        mode,
        batchRun ?? null,
        !batchRun,
      );
      if (!allowed()) return;
      const first = audio?.units.find((u) => u.status !== "empty");
      let started = false;
      if (
        audio &&
        first?.mediaId &&
        audio.run.chapterId === id &&
        audio.run.mode === mode
      ) {
        if (
          batchRun &&
          batch &&
          audio.run.id === batchRun &&
          player.playBatchChapter
        )
          started = await player.playBatchChapter(
            index,
            audio,
            first.index,
            batch.id,
            allowed,
          );
        else if (
          !batchRun &&
          audio.run.adoption === "adopted" &&
          hasCompleteAudio(audio)
        )
          started = await player.start(first.index, audio, {
            follow: true,
            continueBook: true,
            allowed,
          });
      }
      if (!started && allowed())
        setRowError({ id, message: t`所选章节还没有可播放的音频` });
    } catch {
      if (allowed()) setRowError({ id, message: t`未能读取章节音频，请重试` });
    }
  }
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
        const current = target?.chapterId === chapter.id;
        const item = stages.get(chapter.id);
        return (
          <li
            key={chapter.id}
            className={cn("rounded-md", current && "bg-muted")}
          >
            <button
              type="button"
              data-chapter-id={chapter.id}
              aria-current={current || undefined}
              title={chapter.title}
              className="group/row flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onClick={() => void choose(chapter.id)}
            >
              {current ? (
                <Volume2Icon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <PlayIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100"
                />
              )}
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  current && "font-semibold",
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
                  {stageLabel(item, batch.status)}
                </span>
              )}
            </button>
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

export function PlaybackQueue({
  player,
  workspace,
}: {
  player: ChapterPlayerSession;
  workspace?: QueueWorkspace;
}) {
  const projectId =
    player.state.target?.projectId ??
    player.continuousControl?.projectId ??
    workspace?.projectId;
  if (!projectId) return null;
  return (
    <BookQueue
      key={projectId}
      player={player}
      projectId={projectId}
      workspace={workspace?.projectId === projectId ? workspace : undefined}
    />
  );
}

function BookQueue({
  player,
  projectId,
  workspace,
}: {
  player: ChapterPlayerSession;
  projectId: string;
  workspace?: QueueWorkspace;
}) {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const { batch, failed, refresh } = useListeningBatch(
    projectId,
    player.continuousControl?.batchId,
  );
  const target = player.state.target;
  const cursor = player.continuousControl;
  const waiting =
    cursor?.waiting && batch?.id === cursor.batchId
      ? batch.chapters[cursor.index]
      : null;
  const chapterTitle = waiting
    ? t`等待 ${waiting.title}`
    : target?.chapterTitle;

  const label =
    target && !waiting
      ? t`查看《${target.chapterTitle}》播放详情`
      : (chapterTitle ?? t`播放列表`);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            className="h-7 min-w-0 shrink justify-start gap-1.5 px-1.5 text-left"
          />
        }
        data-action="playback-queue"
        aria-label={label}
        title={label}
      >
        <ListMusicIcon className="size-4 text-muted-foreground" />
        <span className="min-w-0 truncate text-xs font-medium text-foreground">
          {chapterTitle ?? t`播放列表`}
        </span>
        {!open && batch && batch.ready < batch.total && (
          <span className="text-xs text-muted-foreground tabular-nums">
            {batch.ready}/{batch.total}
          </span>
        )}
      </PopoverTrigger>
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
        align="start"
        sideOffset={8}
        className="max-h-[min(28rem,var(--available-height,65vh))] w-92 max-w-[calc(100vw-1rem)] gap-0 p-0"
      >
        <PopoverTitle className="sr-only">
          <Trans>播放列表</Trans>
        </PopoverTitle>
        {open && (
          <QueueChapters
            player={player}
            projectId={projectId}
            workspace={workspace}
            batch={batch}
          />
        )}
        {batch && (
          <div className="shrink-0 border-t px-3.5 py-2">
            <BatchSummary batch={batch} />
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
