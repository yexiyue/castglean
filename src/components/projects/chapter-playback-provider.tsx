import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { useVoicePlayer } from "@/components/voices/voice-player";
import { useBatchPlayback } from "@/hooks/use-batch-playback";
import { useBufferedPlayback } from "@/hooks/use-buffered-playback";
import {
  type ChapterPlayerSession,
  useChapterPlayer,
} from "@/hooks/use-chapter-player";
import { useListeningAhead } from "@/hooks/use-listening-ahead";
import { useListeningBookmark } from "@/hooks/use-listening-bookmark";
import { useSleepTimer } from "@/hooks/use-sleep-timer";
import {
  type ChapterAudioStatusView_Serialize,
  commands,
} from "@/lib/bindings";
import { chapterPlaybackIntent } from "@/lib/chapter-playback";
import { onListenPlaybackBlock } from "@/lib/listen-playback";
import { preparedSuccessor } from "@/lib/listening-ahead";

type Source = ChapterAudioStatusView_Serialize | null;
type ReturnTarget = {
  projectId: string;
  chapterId: string;
  range: { start: number; end: number };
  id: number;
};
type ChapterPlaybackContextValue = {
  player: ChapterPlayerSession;
  inlineControls: boolean;
  setInlineControls: (visible: boolean) => void;
  sourceRunId: string | undefined;
  setSource: (source: Source) => void;
  returnTarget: ReturnTarget | null;
  requestReturn: (target: Omit<ReturnTarget, "id">) => void;
  returnToPlayback: (readerProjectId?: string) => void;
  clearReturn: (id: number) => void;
};
const ChapterPlaybackContext =
  createContext<ChapterPlaybackContextValue | null>(null);

/** One player belongs to the desktop session, not the currently rendered chapter. */
export function ChapterPlaybackProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const [inlineControls, setInlineControls] = useState(false);
  const [source, setSource] = useState<Source>(null);
  const [returnTarget, setReturnTarget] = useState<ReturnTarget | null>(null);
  const returnSerial = useRef(0);
  const requestReturn = useCallback(
    (target: Omit<ReturnTarget, "id">) =>
      setReturnTarget({ ...target, id: ++returnSerial.current }),
    [],
  );
  const clearReturn = useCallback(
    (id: number) =>
      setReturnTarget((current) => (current?.id === id ? null : current)),
    [],
  );
  const voicePlayer = useVoicePlayer();
  const media = useChapterPlayer(source, {
    stopOthers: voicePlayer.stop,
    monitor: true,
  });
  const start = media.start;
  const startNext = useEffectEvent(start);
  const stop = media.stop;
  const batchPlayback = useBatchPlayback(media);
  useEffect(
    () => onListenPlaybackBlock(batchPlayback.stop),
    [batchPlayback.stop],
  );
  const switching = !!batchPlayback.cursor?.handoff;
  const waitForSuccessor = useEffectEvent(batchPlayback.followPrepared);
  // The batch handles its own chapters first. Only an opted-in lookahead may
  // continue past the end of an explicitly bounded range.
  const batchEnded = !batchPlayback.cursor && media.state.finishedBatchChapter;
  const finished = switching
    ? undefined
    : batchEnded || media.state.finishedChapter;
  const endedTarget = media.state.target;
  useEffect(() => {
    if (!finished || !endedTarget) return;
    let live = true;
    const allowed = () => live && finished.intent === chapterPlaybackIntent();
    const { projectId, chapterId, mode } = endedTarget;
    const advance = async () => {
      if (batchEnded && !(await commands.listeningAhead(projectId)))
        return false;
      const next = await commands.chapterAudioNext(projectId, chapterId, mode);
      if (!allowed()) return false;
      const first = next?.units.find((unit) => unit.status !== "empty");
      if (next && first?.mediaId)
        return startNext(first.index, next, {
          follow: true,
          continueBook: true,
          allowed,
        });
      const pending = await preparedSuccessor(projectId, chapterId, mode);
      if (!allowed() || !pending) return false;
      waitForSuccessor(
        projectId,
        pending.batchId,
        pending.index,
        pending.chapterId,
      );
      return true;
    };
    void advance()
      .catch(() => false)
      .then((started) => {
        if (!started && allowed()) stop();
      });
    return () => {
      live = false;
    };
  }, [finished, batchEnded, endedTarget, stop]);
  const paused =
    batchPlayback.cursor?.paused ||
    (media.state.active && !media.state.playing);
  let toggleBatchPlayback = batchPlayback.pause;
  if (batchPlayback.cursor?.paused) toggleBatchPlayback = batchPlayback.resume;
  else if (paused) toggleBatchPlayback = media.toggle;
  const player: ChapterPlayerSession = {
    ...media,
    stop: batchPlayback.stop,
    playBatchChapter: batchPlayback.playChapter,
    followPrepared: batchPlayback.followPrepared,
    continuousControl:
      batchPlayback.cursor && !(switching && media.state.active)
        ? {
            projectId: batchPlayback.cursor.projectId,
            batchId: batchPlayback.cursor.batchId,
            index: batchPlayback.cursor.index,
            waiting: !batchPlayback.cursor.runId,
            mediaFailed: batchPlayback.cursor.mediaFailed,
            paused,
            toggle: toggleBatchPlayback,
          }
        : undefined,
  };
  useSleepTimer(player);
  useListeningAhead(player.state);
  useListeningBookmark(player.state);
  useBufferedPlayback(player, batchPlayback.cursor);
  function returnToPlayback(readerProjectId?: string) {
    const { target, unit } = player.state;
    if (!target || !unit) return;
    const { projectId, chapterId } = target;
    requestReturn({ projectId, chapterId, range: unit.range });
    if (readerProjectId !== projectId) {
      void navigate({
        to: "/project/$id",
        params: { id: projectId },
        search: { section: "chapters" },
      });
    }
  }
  const value = {
    player,
    inlineControls,
    setInlineControls,
    sourceRunId: source?.run.id,
    setSource,
    returnTarget,
    requestReturn,
    returnToPlayback,
    clearReturn,
  };
  return (
    <ChapterPlaybackContext.Provider value={value}>
      {children}
    </ChapterPlaybackContext.Provider>
  );
}

export function useChapterPlayback() {
  const value = useContext(ChapterPlaybackContext);
  if (!value) throw new Error("ChapterPlaybackProvider is required");
  return value;
}
