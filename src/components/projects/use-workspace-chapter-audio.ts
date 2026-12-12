import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useBookAudioSettings } from "@/hooks/use-book-audio-settings";
import { useChapterAudio } from "@/hooks/use-chapter-audio";
import { useDefaultNarrator } from "@/hooks/use-default-narrator";
import {
  type ChapterAudioDeviceChoice,
  type ChapterAudioInput,
  type ChapterAudioMode,
  commands,
  events,
  type VoiceRef,
} from "@/lib/bindings";
import { chapterPlaybackIntent, unitTimeline } from "@/lib/chapter-playback";
import { useChapterPlayback } from "./chapter-playback-provider";
import { useSegmentPlayback } from "./use-segment-playback";

/** Owns chapter audio preferences and publishes the selected chapter to the desktop player. */
export function useWorkspaceChapterAudio({
  project,
  chapterId,
  visible,
  readOnly,
  analysisVersion,
  analysisRevision,
  afterPauseExit,
  isCurrentChapter,
}: {
  project: { id: string; title: string; revision: number };
  chapterId: string;
  visible: boolean;
  readOnly: boolean;
  analysisVersion: string | null | undefined;
  analysisRevision: number | undefined;
  afterPauseExit: (action: () => void | Promise<void>) => Promise<boolean>;
  isCurrentChapter: () => boolean;
}) {
  const settings = useBookAudioSettings(project.id, !readOnly && isTauri());
  const preferences = settings.snapshot?.preferences;
  const [viewMode, setViewMode] = useState<{
    chapterId: string;
    mode: ChapterAudioMode;
  } | null>(null);
  useEffect(() => {
    setViewMode((target) => (target?.chapterId === chapterId ? target : null));
  }, [chapterId]);
  const selectedAudioMode = preferences?.mode;
  const audioMode = selectedAudioMode ?? "narrator";
  const displayedMode =
    viewMode?.chapterId === chapterId ? viewMode.mode : audioMode;
  const inspectingOtherMode = displayedMode !== audioMode;
  const audioDevice = preferences?.device ?? null;
  const selectedNarrator = preferences?.voice ?? null;
  const setAudioMode = (value: ChapterAudioMode) => {
    setViewMode(null);
    settings.request({ kind: "mode", value });
  };
  const setAudioDevice = (value: ChapterAudioDeviceChoice | null) =>
    settings.request({ kind: "device", value });
  const setNarratorVoice = (value: VoiceRef) =>
    settings.request({ kind: "voice", value });
  const [isMac, setIsMac] = useState(false);
  useEffect(() => {
    if (!isTauri() || readOnly) return;
    let current = true;
    void commands
      .desktopPlatform()
      .then((platform) => {
        if (current) setIsMac(platform === "macos");
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [readOnly]);
  const narratorVoice = useDefaultNarrator(
    !readOnly && audioMode === "narrator",
    audioDevice,
    project.id,
    chapterId,
  );
  const audioInput = useMemo<ChapterAudioInput>(
    () =>
      audioMode === "narrator"
        ? { mode: "narrator", voice: selectedNarrator, device: audioDevice }
        : { mode: "multi_role", device: audioDevice },
    [audioMode, selectedNarrator, audioDevice],
  );
  const audio = useChapterAudio(project.id, chapterId, audioInput, {
    visible,
    displayedMode,
    generationEnabled:
      !!settings.snapshot && !settings.failed && !settings.saving,
    analysisVersion,
    narratorCatalogPreview: narratorVoice,
    workflowRevision: `${project.revision}:${analysisRevision ?? ""}`,
  });
  const followListeningRequest = useEffectEvent(() => {
    setViewMode(null);
    if (audio.viewing) audio.viewVersion(null);
  });
  useEffect(() => {
    if (readOnly || !isTauri()) return;
    let active = true;
    const subscription = events.chapterListeningRequested.listen(
      ({ payload }) => {
        if (
          active &&
          payload.projectId === project.id &&
          payload.chapterId === chapterId
        )
          followListeningRequest();
      },
    );
    return () => {
      active = false;
      void subscription.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [readOnly, project.id, chapterId]);
  const currentNarrator =
    selectedNarrator ?? audio.frozenNarrator ?? narratorVoice;
  const {
    player,
    setInlineControls,
    setSource,
    returnTarget,
    requestReturn,
    clearReturn,
  } = useChapterPlayback();
  const inlineAudio = visible && audio.desktop && !!settings.snapshot;
  useEffect(() => {
    if (!inlineAudio) return;
    setInlineControls(true);
    return () => setInlineControls(false);
  }, [inlineAudio, setInlineControls]);
  useEffect(() => {
    const status = audio.status;
    setSource(
      status?.run.projectId === project.id && status.run.chapterId === chapterId
        ? status
        : null,
    );
  }, [audio.status, chapterId, project.id, setSource]);
  useEffect(() => () => setSource(null), [setSource]);
  const segmentPlayback = useSegmentPlayback(
    project.id,
    chapterId,
    audio.status,
    player,
  );
  const audioDialogTrigger = useRef<HTMLElement | false | null>(null);
  const [audioDialog, setAudioDialog] = useState<{
    chapterId: string;
    view: "settings" | "check";
  } | null>(null);
  const activeAudioDialog =
    audioDialog &&
    visible &&
    (audioDialog.view === "settings" || audioDialog.chapterId === chapterId)
      ? audioDialog.view
      : null;

  function showAudioDialog(
    view: "settings" | "check",
    trigger = document.activeElement,
  ) {
    if (!activeAudioDialog)
      audioDialogTrigger.current =
        trigger instanceof HTMLElement && trigger !== document.body
          ? trigger
          : null;
    setAudioDialog({ chapterId: chapterId, view });
  }

  function openChapterAudioSettings() {
    void afterPauseExit(() => {
      if (activeAudioDialog === "settings") {
        setAudioDialog(null);
        return;
      }
      setViewMode(null);
      if (settings.snapshot && !settings.snapshot.guideSeen)
        settings.request({ kind: "dismiss_guide" });
      showAudioDialog("settings");
    });
  }

  function closeAudioDialogFor(action: () => void) {
    audioDialogTrigger.current = false;
    setAudioDialog(null);
    action();
  }

  const [listenRequest, setListenRequest] = useState<{
    runId: string;
    intent: number;
  } | null>(null);
  useEffect(() => {
    const status = audio.status;
    if (!listenRequest) return;
    if (
      !visible ||
      !status ||
      status.run.id !== listenRequest.runId ||
      chapterPlaybackIntent() !== listenRequest.intent ||
      ["failed", "cancelled", "cancelling", "interrupted"].includes(
        status.run.status,
      )
    ) {
      setListenRequest(null);
      return;
    }
    const first = unitTimeline(status.units)[0];
    if (first) {
      setListenRequest(null);
      void player.start(first.unit.index, status, {
        follow: true,
        continueBook: true,
      });
    }
  }, [listenRequest, visible, audio.status, player.start]);
  function startChapterAudio(restart?: boolean) {
    if (
      !visible ||
      readOnly ||
      !settings.snapshot ||
      settings.failed ||
      settings.saving
    )
      return;
    void afterPauseExit(async () => {
      const intent = chapterPlaybackIntent();
      const result = await audio.start(restart);
      if (!restart && typeof result === "object" && isCurrentChapter())
        setListenRequest({ runId: result.runId, intent });
      if (result === "blocked" && isCurrentChapter())
        showAudioDialog("check", null);
    });
  }

  return {
    audio,
    inspectingOtherMode,
    audioMode,
    settings,
    selectedAudioMode,
    setAudioMode,
    setViewMode,
    audioDevice,
    isMac,
    setAudioDevice,
    setNarratorVoice,
    currentNarrator,
    player,
    returnTarget,
    requestReturn,
    clearReturn,
    segmentPlayback,
    activeAudioDialog,
    audioDialogTrigger,
    setAudioDialog,
    showAudioDialog,
    openChapterAudioSettings,
    closeAudioDialogFor,
    startChapterAudio,
  };
}
