import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { LocateFixedIcon, SquareIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { usePlaybackQueue } from "@/hooks/use-playback-queue";
import { ChapterSeekBar } from "./chapter-seek-bar";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import { formatClock } from "@/lib/chapter-playback";
import { ChapterTransport } from "./chapter-transport";
import { PlaybackQueue, PlaybackQueueStatus } from "./playback-queue";
import { useChapterPlayback } from "./chapter-playback-provider";

export function ChapterPlaybackClock({
  time,
  duration,
  clock,
}: Pick<ChapterPlayerSession["state"], "time" | "duration" | "clock">) {
  return (
    <>
      {clock === "range" && (
        <>
          <Trans>可播区间</Trans>
          {" · "}
        </>
      )}
      {clock === "clip" && (
        <>
          <Trans>片段试听</Trans>
          {" · "}
        </>
      )}
      <span className="font-medium text-foreground">{formatClock(time)}</span>
      {" / "}
      {formatClock(duration)}
    </>
  );
}

/** The single control surface for the frozen chapter playback session. */
export function ChapterPlaybackBar() {
  const { player, requestReturn } = useChapterPlayback();
  const navigate = useNavigate();
  return (
    <ChapterPlaybackControls
      player={player}
      onReturn={() => {
        const target = player.state.target;
        const range = player.state.unit?.range;
        if (!target || !range) return;
        requestReturn({
          projectId: target.projectId,
          chapterId: target.chapterId,
          range,
        });
        void navigate({
          to: "/project/$id",
          params: { id: target.projectId },
          search: { section: "chapters" },
        });
      }}
    />
  );
}

export function ChapterPlaybackControls({
  player,
  onReturn,
}: {
  player: ChapterPlayerSession;
  onReturn: () => void;
}) {
  const { t } = useLingui();
  const { state } = player;
  const queue = usePlaybackQueue(player);
  const retry = state.failed && state.gapIndex == null;
  const chapterTitle = state.target?.chapterTitle;
  let notice = queue.rowError?.message;
  if (retry) notice = t`播放失败`;
  else if (chapterTitle && state.gapIndex != null)
    notice = t`「${chapterTitle}」有后续片段暂不可播放。`;
  return (
    <section
      aria-label={t`章节播放控制`}
      data-slot="chapter-playback-bar"
      className="relative grid h-11 shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-1 border-t bg-card px-2 text-xs"
    >
      {(state.active || retry) && state.duration > 0 && (
        <ChapterSeekBar
          key={state.target?.runId}
          time={state.time}
          duration={state.duration}
          onSeek={player.seek}
        />
      )}
      {/* 左区只读：播放会话指向的章名与时间或提示；可点击的控件都在右区。 */}
      <div
        data-slot="playback-status"
        className="flex min-w-0 items-center gap-2 overflow-hidden"
      >
        <PlaybackQueueStatus queue={queue} />
        {notice ? (
          <span
            role="status"
            className="ml-auto max-w-[50%] min-w-0 shrink-0 truncate"
            title={notice}
          >
            {notice}
          </span>
        ) : (
          state.duration > 0 && (
            <span className="ml-auto min-w-0 shrink-0 truncate text-muted-foreground tabular-nums">
              <ChapterPlaybackClock
                time={state.time}
                duration={state.duration}
                clock={state.clock}
              />
            </span>
          )
        )}
      </div>
      <ChapterTransport player={player} queue={queue} />
      <div
        data-slot="playback-actions"
        className="flex min-w-0 items-center justify-end gap-1"
      >
        <PlaybackQueue queue={queue} />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t`返回播放位置`}
          title={t`返回播放位置`}
          disabled={!state.unit?.range}
          onClick={onReturn}
        >
          <LocateFixedIcon />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t`停止播放`}
          title={t`停止播放`}
          onClick={player.stop}
        >
          <SquareIcon />
        </Button>
      </div>
    </section>
  );
}
