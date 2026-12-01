import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  type ByteRange,
  commands,
  type ListeningBookmark,
} from "@/lib/bindings";
import {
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
      let range =
        shelfError?.range ?? (current && playing ? unit?.range : null);
      if (!range) {
        const status = await commands.chapterAudioStatus(
          bookmark.projectId,
          bookmark.chapterId,
          null,
          bookmark.runId,
          false,
        );
        const unit = status?.units.find(
          (unit) => unit.index === bookmark.unitIndex && unit.mediaId,
        );
        if (!allowed()) return;
        if (!status || !unit) throw new Error("Bookmark unavailable");
        const started = await player.start(unit.index, status, {
          follow: true,
          continueBook: true,
          offsetMs: bookmark.offsetMs,
          allowed,
        });
        if (!started) {
          // A retained active session cannot publish another target's plan failure.
          if (player.state.active && allowed())
            setLocalFailure({ runId: bookmark.runId, intent: request });
          return;
        }
        if (!live.current) return;
        range = unit.range;
      }
      // Starting the media claims a new intent. Navigation belongs to that claim.
      const navigationIntent = chapterPlaybackIntent();
      const location = {
        projectId: bookmark.projectId,
        chapterId: bookmark.chapterId,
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
            runId: bookmark.runId,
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
  return (
    <section>
      <Button
        disabled={pending === intent}
        onClick={() => void resume(bookmark)}
      >
        {shelfError?.range
          ? t`重试定位`
          : shelfError || playbackError
            ? t`重试播放《${project.title}》· ${bookmark.chapterTitle}`
            : t`继续听《${project.title}》· ${bookmark.chapterTitle}`}
      </Button>
      {shelfError && (
        <span className="sr-only" role="status">
          {shelfError.range
            ? t`无法定位这段原文。`
            : t`未能读取章节音频，请重试`}
        </span>
      )}
    </section>
  );
}
