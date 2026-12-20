import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { LocateFixedIcon, PlayIcon, RotateCcwIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  type ByteRange,
  commands,
  type ListeningBookmark,
} from "@/lib/bindings";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import {
  bookmarkStart,
  chapterPlaybackIntent,
  requestChapterPlayback,
} from "@/lib/chapter-playback";
import { useChapterPlayback } from "./chapter-playback-provider";

export function ContinueListening({
  projects,
}: {
  projects: { id: string; title: string }[];
}) {
  const { t } = useLingui();
  const navigate = useNavigate();
  const { player, requestReturn } = useChapterPlayback();
  const [saved, setSaved] = useState<ListeningBookmark | null>(null);
  const [localFailure, setLocalFailure] = useState<{
    runId: string;
    intent: number;
    range?: ByteRange;
  } | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  const live = useRef(true);
  const latestPlayer = useRef(player);
  latestPlayer.current = player;
  useEffect(() => {
    let reading = true;
    live.current = true;
    void commands.appStateSnapshot().then(
      (state) => {
        if (reading) setSaved(state.bookmark);
      },
      () => {},
    );
    return () => {
      reading = false;
      live.current = false;
    };
  }, []);
  const { target, unit, playing, clock, failed, offsetMs } = player.state;
  const current =
    target && unit && clock !== "clip" && offsetMs != null
      ? { ...target, unitIndex: unit.index, offsetMs }
      : null;
  const bookmark = current ?? saved;
  const project = projects.find((p) => p.id === bookmark?.projectId);
  if (!project || !bookmark) return null;
  const intent = chapterPlaybackIntent();
  const shelfError =
    localFailure?.runId === bookmark.runId && localFailure.intent === intent
      ? localFailure
      : null;
  const playbackError =
    failed && clock !== "clip" && target?.runId === bookmark.runId;
  async function resume(bookmark: ListeningBookmark) {
    const request = requestChapterPlayback();
    const allowed = () =>
      live.current &&
      chapterPlaybackIntent() === request &&
      latestPlayer.current.state.target === target &&
      latestPlayer.current.continuousControl?.batchId ===
        player.continuousControl?.batchId;
    setPending(request);
    setLocalFailure(null);
    try {
      let { chapterId, runId } = bookmark;
      let range =
        shelfError?.range ?? (current && playing ? unit?.range : null);
      if (!range) {
        let status = await commands.chapterAudioStatus(
          bookmark.projectId,
          bookmark.chapterId,
          null,
          bookmark.runId,
          false,
        );
        if (!allowed()) return;
        let point = status && bookmarkStart(status, bookmark);
        if (!status || !point) throw new Error("Bookmark unavailable");
        if (point.atEnd && hasCompleteAudio(status)) {
          const next = await commands.chapterAudioNext(
            bookmark.projectId,
            bookmark.chapterId,
            status.run.mode,
          );
          if (!allowed()) return;
          const first = next?.units.find((item) => item.status !== "empty");
          if (next && first?.mediaId) {
            status = next;
            point = { unit: first, offsetMs: 0, atEnd: false };
            chapterId = next.run.chapterId;
            runId = next.run.id;
          }
        }
        const started = await player.start(point.unit.index, status, {
          follow: true,
          continueBook: true,
          offsetMs: point.offsetMs,
          allowed,
        });
        if (!started) {
          // A retained active session cannot publish another target's plan failure.
          if (player.state.active && allowed())
            setLocalFailure({ runId: bookmark.runId, intent: request });
          return;
        }
        if (!live.current) return;
        range = point.unit.range;
      }
      // Starting the media claims a new intent. Navigation belongs to that claim.
      const navigationIntent = chapterPlaybackIntent();
      const location = {
        projectId: bookmark.projectId,
        chapterId,
        range,
      };
      requestReturn(location);
      await navigate({
        to: "/project/$id",
        params: { id: bookmark.projectId },
        search: { section: "chapters" },
      }).catch(() => {
        if (live.current && chapterPlaybackIntent() === navigationIntent)
          setLocalFailure({
            runId,
            intent: navigationIntent,
            range: location.range,
          });
      });
    } catch {
      if (allowed())
        setLocalFailure({ runId: bookmark.runId, intent: request });
    } finally {
      if (live.current)
        setPending((active) => (active === request ? null : active));
    }
  }
  const retry = shelfError || playbackError;
  const returning = !!current && playing && !retry;
  const Icon = retry ? RotateCcwIcon : returning ? LocateFixedIcon : PlayIcon;
  const action = shelfError?.range
    ? t`重试定位`
    : retry
      ? t`重试播放`
      : returning
        ? t`返回播放位置`
        : t`继续听`;
  return (
    <section className="border-b px-3 pt-1 pb-5">
      <div className="flex items-center gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold" title={project.title}>
            {project.title}
          </h2>
          <p
            className="mt-1 truncate text-sm text-muted-foreground"
            title={bookmark.chapterTitle}
          >
            {bookmark.chapterTitle}
          </p>
        </div>
        <Button
          disabled={pending === intent}
          aria-label={t`${action}《${project.title}》· ${bookmark.chapterTitle}`}
          onClick={() => void resume(bookmark)}
        >
          <Icon data-icon="inline-start" />
          {action}
        </Button>
      </div>
      {shelfError && (
        <span className="mt-2 block text-sm text-destructive" role="status">
          {shelfError.range
            ? t`无法定位这段原文。`
            : t`未能读取章节音频，请重试`}
        </span>
      )}
    </section>
  );
}
