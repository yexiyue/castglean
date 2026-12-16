import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { useBookAudioSettings } from "@/hooks/use-book-audio-settings";
import { useChapterAudio } from "@/hooks/use-chapter-audio";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import { useDefaultNarrator } from "@/hooks/use-default-narrator";
import {
  type ChapterAudioDeviceChoice,
  type ChapterAudioInput,
  type ChapterAudioMode,
  commands,
  type PlaybackMode,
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
  const settingsReady = !!preferences && !settings.failed && !settings.saving;
  const autoStyle = preferences?.autoStyle ?? true;
  const audioMode = preferences?.mode ?? "narrator";
  const displayedMode =
    viewMode?.chapterId === chapterId ? viewMode.mode : audioMode;
  const inspectingOtherMode = displayedMode !== audioMode;
  const audioDevice = preferences?.device ?? null;
  const selectedNarrator = preferences?.voice ?? null;
  const setAudioMode = (value: ChapterAudioMode) => {
    setViewMode(null);
    settings.request({ kind: "mode", value });
  };
  const setPlayback = (value: PlaybackMode) =>
    settings.request({ kind: "playback", value });
  const setAutoStyle = (value: boolean) =>
    settings.request({ kind: "auto_style", value });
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

  const { prepared } = useListeningBatch(readOnly ? undefined : project.id);
  const audio = useChapterAudio(project.id, chapterId, audioInput, {
    visible,
    displayedMode,
    generationEnabled: settingsReady,
    preferCastWhenEmpty:
      !!preferences && !preferences.mode && !preferences.voice,
    inspectProduction: !!activeAudioDialog,
    analysisVersion,
    narratorCatalogPreview: narratorVoice,
    workflowRevision: `${project.revision}:${analysisRevision ?? ""}:${autoStyle}:${prepared ?? ""}`,
  });
  const currentNarrator =
    selectedNarrator ?? audio.frozenNarrator ?? narratorVoice;
  const {
    player,
    setInlineControls,
    setSource,
    returnTarget,
    returnToPlayback,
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
    if (!visible || readOnly || !settingsReady) return;
    void afterPauseExit(async () => {
      const intent = chapterPlaybackIntent();
      const result = await audio.start(restart);
      // Retrying a production job must not replace playback of an adopted recording.
      if (
        !restart &&
        !audio.priorComplete &&
        typeof result === "object" &&
        isCurrentChapter()
      )
        setListenRequest({ runId: result.runId, intent });
      if (result === "blocked" && isCurrentChapter())
        showAudioDialog("check", null);
    });
  }

  return {
    audio,
    inspectingOtherMode,
    audioMode: inspectingOtherMode ? audioMode : audio.mode,
    settings,
    settingsReady,
    setAudioMode,
    setViewMode,
    playback: preferences?.playback ?? "continuous",
    setPlayback,
    autoStyle,
    setAutoStyle,
    audioDevice,
    isMac,
    setAudioDevice,
    setNarratorVoice,
    currentNarrator,
    player,
    returnTarget,
    returnToPlayback,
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
