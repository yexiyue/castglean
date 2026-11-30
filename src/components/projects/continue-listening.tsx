import { Trans, useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { commands, type ListeningBookmark } from "@/lib/bindings";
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
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    void commands.appStateSnapshot().then(
      (state) => {
        if (live.current) setSaved(state.bookmark);
      },
      () => {},
    );
    return () => {
      live.current = false;
    };
  }, []);
  const { target, unit, playing, clock, failed, offsetMs } = player.state;
  const current =
    target && unit && clock !== "clip" && !failed && offsetMs != null
      ? { ...target, unitIndex: unit.index, offsetMs }
      : null;
  const bookmark = current ?? saved;
  const project = projects.find((p) => p.id === bookmark?.projectId);
  if (!project || !bookmark) return null;
  async function resume(bookmark: ListeningBookmark, title: string) {
    setBusy(true);
    setError(false);
    try {
      let range = current && playing ? unit?.range : null;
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
        if (!live.current) return;
        if (
          !status ||
          !unit ||
          !(await player.start(unit.index, status, {
            follow: true,
            offsetMs: bookmark.offsetMs,
            projectTitle: title,
          }))
        )
          throw new Error();
        range = unit.range;
      }
      requestReturn({
        projectId: bookmark.projectId,
        chapterId: bookmark.chapterId,
        range,
      });
      await navigate({
        to: "/project/$id",
        params: { id: bookmark.projectId },
        search: { section: "chapters" },
      });
    } catch {
      if (live.current) setError(true);
    } finally {
      if (live.current) setBusy(false);
    }
  }
  return (
    <section>
      <Button
        disabled={busy}
        onClick={() => void resume(bookmark, project.title)}
      >{t`继续听《${project.title}》· ${bookmark.chapterTitle}`}</Button>
      {error && (
        <p role="alert">
          <Trans>无法恢复上次播放，请从目录打开章节。</Trans>
        </p>
      )}
    </section>
  );
}
