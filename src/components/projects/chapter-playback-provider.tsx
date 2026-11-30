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
import { useBufferedPlayback } from "@/hooks/use-buffered-playback";
import {
  type ChapterPlayerSession,
  useChapterPlayer,
} from "@/hooks/use-chapter-player";
import { useBatchPlayback } from "@/hooks/use-batch-playback";
import { useListeningBookmark } from "@/hooks/use-listening-bookmark";
import { chapterPlaybackIntent } from "@/lib/chapter-playback";
import { isTauri } from "@tauri-apps/api/core";
import {
  commands,
  events,
  type ChapterAudioStatusView_Serialize,
} from "@/lib/bindings";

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
  setSource: (source: Source) => void;
  returnTarget: ReturnTarget | null;
  requestReturn: (target: Omit<ReturnTarget, "id">) => void;
  clearReturn: (id: number) => void;
};
const ChapterPlaybackContext =
  createContext<ChapterPlaybackContextValue | null>(null);

/** One player belongs to the desktop session, not the currently rendered chapter. */
export function ChapterPlaybackProvider({ children }: { children: ReactNode }) {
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
  const finished = media.state.finishedChapter;
  useEffect(() => {
    if (!finished) return;
    let live = true;
    const allowed = () => live && finished.intent === chapterPlaybackIntent();
    const { target, mode } = finished;
    void commands
      .chapterAudioNext(target.projectId, target.chapterId, mode)
      .then(async (next) => {
        const first = next?.units.find((unit) => unit.status !== "empty");
        if (!allowed()) return;
        if (!next || !first?.mediaId) {
          stop();
          return;
        }
        const started = await startNext(first.index, next, {
          follow: true,
          continueBook: true,
          allowed,
        });
        if (!started && allowed()) stop();
      })
      .catch(() => {
        if (allowed()) stop();
      });
    return () => {
      live = false;
    };
  }, [finished, stop]);
  const pending = useRef<{ goalId: string; intent: number } | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const requested = events.chapterListeningRequested.listen(({ payload }) => {
      if (active)
        pending.current = {
          goalId: payload.goalId,
          intent: chapterPlaybackIntent(),
        };
    });
    const ready = events.chapterListeningReady.listen(async ({ payload }) => {
      const current = pending.current;
      if (!active || current?.goalId !== payload.goalId) return;
      const status = await commands
        .chapterAudioStatus(
          payload.projectId,
          payload.chapterId,
          "multi_role",
          payload.runId,
          false,
        )
        .catch(() => null);
      const allowed = () =>
        active &&
        pending.current === current &&
        current.intent === chapterPlaybackIntent();
      if (!allowed()) return;
      const first = status?.units.find((unit) => unit.status !== "empty");
      if (status && first?.mediaId)
        await start(first.index, status, { follow: true, allowed });
      if (pending.current === current) pending.current = null;
    });
    return () => {
      active = false;
      for (const registration of [requested, ready])
        void registration.then(
          (stop) => stop(),
          () => {},
        );
    };
  }, [start]);
  const batchPlayback = useBatchPlayback(media);
  const batchEnded =
    !!media.state.finishedBatchChapter && !batchPlayback.cursor;
  useEffect(() => {
    if (batchEnded) stop();
  }, [batchEnded, stop]);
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
    continuousControl: batchPlayback.cursor
      ? {
          projectId: batchPlayback.cursor.projectId,
          batchId: batchPlayback.cursor.batchId,
          index: batchPlayback.cursor.index,
          waiting: !batchPlayback.cursor.runId,
          paused,
          toggle: toggleBatchPlayback,
        }
      : undefined,
  };
  useListeningBookmark(player.state);
  useBufferedPlayback(player, batchPlayback.cursor);
  const value = {
    player,
    inlineControls,
    setInlineControls,
    setSource,
    returnTarget,
    requestReturn,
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
