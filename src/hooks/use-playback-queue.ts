import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import {
  type ChapterAudioMode,
  type Configuration,
  commands,
  type ListeningBatch_Serialize,
  type ListeningBookmark,
  type VoiceRef,
} from "@/lib/bindings";
import { hasCompleteAudio } from "@/lib/chapter-audio";
import {
  bookmarkStart,
  chapterPlaybackIntent,
  requestChapterPlayback,
} from "@/lib/chapter-playback";
import { captureAnalyticsEvent } from "@/lib/telemetry";
import { useListeningManagement } from "./use-listening-management";

export function hasVisibleListeningBatch(
  batch: ListeningBatch_Serialize | null | undefined,
): boolean {
  if (!batch || batch.chapters.length === 0) return false;
  if (
    batch.status === "finished" &&
    batch.total === 1 &&
    batch.ready === 1 &&
    !batch.settingsSaveFailed
  ) {
    return false;
  }
  return true;
}

export type QueueWorkspace = {
  projectId: string;
  chapters: { id: string; title: string }[];
  chapterId: string;
  mode: ChapterAudioMode;
  narrator: VoiceRef | null;
  settingsReady: boolean;
  recordingRevision?: string;
  configuration: Configuration | null;
};

export function usePlaybackQueue(
  player: ChapterPlayerSession,
  local?: QueueWorkspace,
) {
  const { t } = useLingui();
  const target = player.state.target;
  const cursor = player.continuousControl;
  const [open, setPanelOpen] = useState(false);
  const [rangeProject, setRangeProject] = useState<string>();
  function setOpen(next: boolean, hasBatch = hasVisibleBatch) {
    if (!next) setRangeProject(undefined);
    if (next && !open)
      captureAnalyticsEvent("listening_queue_opened", {
        has_batch: hasBatch,
      });
    setPanelOpen(next);
  }
  const playbackProject = cursor?.waiting
    ? cursor.projectId
    : (target?.projectId ?? cursor?.projectId ?? local?.projectId);
  const projectId =
    open && rangeProject && rangeProject === local?.projectId
      ? rangeProject
      : playbackProject;
  const workspace = local?.projectId === projectId ? local : undefined;
  const { batch, failed, refresh } = useListeningBatch(
    projectId,
    cursor?.waiting && cursor.projectId === projectId ? cursor.batchId : null,
  );
  const otherBook = useListeningBatch(workspace ? undefined : local?.projectId);
  const localPlan = workspace ? batch : otherBook.batch;
  const hasVisibleBatch = hasVisibleListeningBatch(batch);
  const waiting =
    cursor?.waiting && batch?.id === cursor.batchId
      ? batch.chapters[cursor.index]
      : undefined;
  const selected = cursor?.waiting
    ? waiting?.chapterId
    : (target?.chapterId ?? workspace?.chapterId);

  const [directory, setDirectory] = useState<{
    projectId: string;
    chapters: QueueWorkspace["chapters"];
  }>();
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [lastError, setRowError] = useState<{
    id: string;
    projectId: string;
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
    setPanelOpen(false);
    setRangeProject(undefined);
    return () => {
      request.current?.abort();
    };
  }, [playbackProject, local?.projectId]);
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
  async function choose(
    id: string,
    override?: {
      projectId: string;
      mode?: ChapterAudioMode;
      bookmark?: ListeningBookmark;
      restart?: boolean;
      prepare?: boolean;
    },
  ) {
    request.current?.abort();
    setRowError(null);
    const targetProjectId = override?.projectId ?? projectId;
    if (!targetProjectId) return;
    if (
      (player.state.active || player.state.failed) &&
      !override?.restart &&
      !override?.bookmark &&
      target?.projectId === targetProjectId &&
      target?.chapterId === id &&
      !(targetProjectId === projectId && waiting)
    ) {
      if (player.state.failed && player.state.gapIndex == null) player.retry();
      else if (player.state.active)
        (player.continuousControl?.toggle ?? player.toggle)();
      return true;
    }
    captureAnalyticsEvent("listening_chapter_selected", {
      entry: open ? "queue" : override ? "directory" : "transport",
      action: override?.restart
        ? "restart"
        : override?.bookmark
          ? "resume"
          : "play",
    });
    const matchingBatch = [localPlan, batch].find(
      (plan) => plan?.projectId === targetProjectId,
    );
    const mode =
      override?.mode ??
      (targetProjectId === projectId && waiting
        ? matchingBatch?.mode
        : undefined) ??
      (target?.projectId === targetProjectId ? target?.mode : undefined) ??
      (workspace?.projectId === targetProjectId
        ? workspace?.mode
        : undefined) ??
      matchingBatch?.mode;
    if (!mode) return;
    // Invalidate any earlier pending handoff before it can obtain a candidate.
    // Preserve a buffered gap until a replacement has actually started.
    const intent =
      player.state.bufferIntent == null
        ? requestChapterPlayback()
        : chapterPlaybackIntent();
    const selection = player.beginChapterChoice();
    request.current = selection;
    const allowed = () =>
      !selection.signal.aborted && chapterPlaybackIntent() === intent;
    const index =
      matchingBatch?.chapters.findIndex((c) => c.chapterId === id) ?? -1;
    const item = matchingBatch?.chapters[index];
    const batchRun =
      matchingBatch?.mode === mode &&
      item?.stage !== "failed" &&
      (matchingBatch.status === "running" ||
        player.continuousControl?.batchId === matchingBatch.id) &&
      player.playBatchChapter
        ? item?.runId
        : null;
    try {
      const audio = await commands.chapterAudioStatus(
        targetProjectId,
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
        audio.run.projectId === targetProjectId &&
        audio.run.chapterId === id &&
        audio.run.mode === mode
      ) {
        const bookmark = override?.bookmark;
        const position =
          bookmark && bookmark.runId === audio.run.id
            ? bookmarkStart(audio, bookmark)
            : null;
        if (position && !position.atEnd) {
          started = await player.start(position.unit.index, audio, {
            offsetMs: position.offsetMs,
            follow: true,
            continueBook: true,
            allowed,
            choice: selection.signal,
          });
        } else if (
          batchRun &&
          matchingBatch &&
          audio.run.id === batchRun &&
          player.playBatchChapter
        )
          started = await player.playBatchChapter(
            index,
            audio,
            first.index,
            matchingBatch.id,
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
      if (started === undefined && allowed() && override?.prepare)
        return "missing" as const;
      if (!started && allowed())
        setRowError({
          id,
          projectId: targetProjectId,
          from: selected,
          message:
            started === false
              ? t`未能读取章节音频，请重试`
              : t`所选章节还没有可播放的音频`,
        });
      return started === true;
    } catch {
      if (allowed())
        setRowError({
          id,
          projectId: targetProjectId,
          from: selected,
          message: t`未能读取章节音频，请重试`,
        });
    } finally {
      selection.abort();
      if (request.current === selection) request.current = null;
    }
  }
  const management = useListeningManagement(
    local,
    player,
    localPlan,
    workspace ? refresh : otherBook.refresh,
    choose,
    open,
    (next) => {
      setRangeProject(next ? local?.projectId : undefined);
      setOpen(next, hasVisibleListeningBatch(localPlan));
    },
    () => setRowError(null),
  );
  const at = chapters?.findIndex((chapter) => chapter.id === selected) ?? -1;
  return {
    projectId,
    workspace,
    management: workspace ? management : undefined,
    directoryManagement: management,
    directoryBatch: hasVisibleListeningBatch(localPlan) ? localPlan : null,
    batch,
    hasVisibleBatch,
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
