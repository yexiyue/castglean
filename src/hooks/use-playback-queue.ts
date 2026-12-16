import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import {
  type ChapterAudioMode,
  type Configuration,
  commands,
  type VoiceRef,
} from "@/lib/bindings";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import { chapterPlaybackIntent } from "@/lib/chapter-playback";

export type QueueWorkspace = {
  projectId: string;
  chapters: { id: string; title: string }[];
  chapterId: string;
  mode: ChapterAudioMode;
  narrator: VoiceRef | null;
  settingsReady: boolean;
  configuration: Configuration | null;
};

export function usePlaybackQueue(
  player: ChapterPlayerSession,
  local?: QueueWorkspace,
) {
  const { t } = useLingui();
  const target = player.state.target;
  const cursor = player.continuousControl;
  const projectId = cursor?.waiting
    ? cursor.projectId
    : (target?.projectId ?? cursor?.projectId ?? local?.projectId);
  const workspace = local?.projectId === projectId ? local : undefined;
  const { batch, failed, refresh } = useListeningBatch(
    projectId,
    cursor?.batchId,
  );
  const waiting =
    cursor?.waiting && batch?.id === cursor.batchId
      ? batch.chapters[cursor.index]
      : undefined;
  const selected = cursor?.waiting
    ? waiting?.chapterId
    : (target?.chapterId ?? workspace?.chapterId);
  const [open, setOpen] = useState(false);
  const [directory, setDirectory] = useState<{
    projectId: string;
    chapters: QueueWorkspace["chapters"];
  }>();
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [lastError, setRowError] = useState<{
    id: string;
    from?: string;
    message: string;
  } | null>(null);
  const rowError = lastError?.from === selected ? lastError : null;
  const request = useRef<AbortController | null>(null);
  const provided = workspace?.chapters;
  const chapters =
    provided ??
    (directory?.projectId === projectId ? directory?.chapters : undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Pending choices and feedback belong to one book.
  useEffect(() => {
    setRowError(null);
    setOpen(false);
    return () => {
      request.current?.abort();
    };
  }, [projectId]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry the directory read on demand.
  useEffect(() => {
    if (!projectId || provided) return;
    let live = true;
    setLoadFailed(false);
    void commands.localProjectSnapshot(projectId).then(
      (book) => {
        if (live) setDirectory({ projectId, chapters: book.chapters });
      },
      () => {
        if (live) setLoadFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [projectId, provided, attempt]);
  async function choose(id: string) {
    request.current?.abort();
    setRowError(null);
    if (!projectId) return;
    if (target?.chapterId === id && !waiting) {
      if (player.state.failed && player.state.gapIndex == null) player.retry();
      return;
    }
    const mode =
      (waiting ? batch?.mode : target?.mode) ?? workspace?.mode ?? batch?.mode;
    if (!mode) return;
    const selection = player.beginChapterChoice();
    request.current = selection;
    const intent = chapterPlaybackIntent();
    const allowed = () =>
      !selection.signal.aborted && chapterPlaybackIntent() === intent;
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
        true,
      );
      if (!allowed()) return;
      const first = audio?.units.find((u) => u.status !== "empty");
      let started: boolean | undefined;
      if (
        audio &&
        first?.mediaId &&
        audio.run.projectId === projectId &&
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
            selection.signal,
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
            choice: selection.signal,
          });
      }
      if (!started && allowed())
        setRowError({
          id,
          from: selected,
          message:
            started === false
              ? t`未能读取章节音频，请重试`
              : t`所选章节还没有可播放的音频`,
        });
    } catch {
      if (allowed())
        setRowError({
          id,
          from: selected,
          message: t`未能读取章节音频，请重试`,
        });
    } finally {
      selection.abort();
      if (request.current === selection) request.current = null;
    }
  }
  const at = chapters?.findIndex((chapter) => chapter.id === selected) ?? -1;
  return {
    projectId,
    workspace,
    batch,
    failed,
    refresh,
    waiting,
    waitingControl: cursor?.waiting ? cursor : undefined,
    target,
    open,
    setOpen,
    chapters,
    rowError,
    loadFailed,
    choose,
    selected,
    previous: at > 0 ? chapters?.[at - 1] : undefined,
    next: at >= 0 ? chapters?.[at + 1] : undefined,
    retry: () => setAttempt((n) => n + 1),
  };
}

export type PlaybackQueueState = ReturnType<typeof usePlaybackQueue>;
