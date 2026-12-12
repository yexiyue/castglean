import { convertFileSrc } from "@tauri-apps/api/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { commands } from "@/lib/bindings";
import { pauseChapterPlayback } from "@/lib/chapter-playback";
import {
  VoicePlayback,
  type VoicePlaybackSnapshot,
} from "@/lib/voice-playback";

const INLINE_WAVEFORM_BARS = 32;

function downsamplePeaks(
  peaks: number[][] | undefined,
  barCount = INLINE_WAVEFORM_BARS,
): number[] | null {
  const channel = peaks?.[0];
  if (!channel || channel.length === 0) return null;
  const bars: number[] = [];
  const bucketSize = channel.length / barCount;
  let maxPeak = 0;
  for (let index = 0; index < barCount; index++) {
    const start = Math.floor(index * bucketSize);
    const end = Math.max(start + 1, Math.floor((index + 1) * bucketSize));
    let peak = 0;
    for (
      let cursor = start;
      cursor < end && cursor < channel.length;
      cursor++
    ) {
      const amplitude = Math.abs(channel[cursor] ?? 0);
      if (amplitude > peak) peak = amplitude;
    }
    bars.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }
  if (maxPeak <= 0) return bars.map(() => 0.18);
  return bars.map((value) => Math.max(0.14, value / maxPeak));
}

const PlayerContext = createContext<{
  play: (
    id: string,
    label: string,
    transcript?: string,
    onStarted?: () => void,
  ) => Promise<void>;
  toggle: (id: string, label: string, transcript?: string) => Promise<void>;
  activeId: string | null;
  playingId: string | null;
  loadingId: string | null;
  errorId: string | null;
  inlineErrorId: string | null;
  currentTime: number;
  duration: number;
  peaks: number[] | null;
  seek: (id: string, fraction: number) => void;
  reserveInline: () => () => boolean;
  toggleInline: (
    id: string,
    label: string,
    onStarted?: () => void,
  ) => Promise<void>;
  stopInline: (id: string) => void;
  stop: () => Promise<void>;
}>({
  play: async () => {},
  toggle: async () => {},
  activeId: null,
  playingId: null,
  loadingId: null,
  errorId: null,
  inlineErrorId: null,
  currentTime: 0,
  duration: 0,
  peaks: null,
  seek: () => {},
  reserveInline: () => () => false,
  toggleInline: async () => {},
  stopInline: () => {},
  stop: async () => {},
});
export function useVoicePlayer() {
  return useContext(PlayerContext);
}
export function VoicePlayerProvider({ children }: { children: ReactNode }) {
  const [{ source, error }, setSnapshot] = useState<VoicePlaybackSnapshot>({
    source: null,
    error: false,
  });
  const [playback] = useState(
    () =>
      new VoicePlayback(
        commands,
        (id) => new Audio(convertFileSrc(id, "voice-audio")),
        setSnapshot,
      ),
  );
  const inlineId = useRef<string | null>(null);
  const playbackRequest = useRef(0);
  const media = source?.playback?.media;
  const [playingMedia, setPlayingMedia] = useState<HTMLAudioElement | null>(
    null,
  );
  const [currentTime, setCurrentTime] = useState(0);
  useEffect(() => {
    if (!media) {
      setPlayingMedia(null);
      setCurrentTime(0);
      return;
    }
    const sync = () =>
      setPlayingMedia(media.paused || media.ended ? null : media);
    const syncTime = () => {
      const time = Number.isFinite(media.currentTime) ? media.currentTime : 0;
      setCurrentTime(media.ended ? 0 : time);
    };
    const events = ["play", "pause", "ended", "error", "emptied"];
    const timeEvents = [
      "timeupdate",
      "seeked",
      "loadedmetadata",
      "ended",
      "emptied",
    ];
    for (const event of events) media.addEventListener(event, sync);
    for (const event of timeEvents) media.addEventListener(event, syncTime);
    sync();
    syncTime();
    return () => {
      for (const event of events) media.removeEventListener(event, sync);
      for (const event of timeEvents)
        media.removeEventListener(event, syncTime);
    };
  }, [media]);
  const activeId = source?.id ?? null;
  const playingId =
    !error && media && playingMedia === media ? source.id : null;
  const loadingId = !error && source && !source.playback ? source.id : null;
  const errorId = error ? (source?.id ?? inlineId.current) : null;
  const inlineErrorId = errorId;
  const duration = source?.playback?.waveform.duration ?? 0;
  const peaks = useMemo(
    () => downsamplePeaks(source?.playback?.waveform.peaks),
    [source?.playback?.waveform.peaks],
  );
  const stop = useCallback(() => {
    playbackRequest.current++;
    inlineId.current = null;
    return playback.stop();
  }, [playback]);
  const stopInline = useCallback(
    (id: string) => {
      if (inlineId.current !== id) return;
      inlineId.current = null;
      void playback.stop();
    },
    [playback],
  );
  const seek = useCallback(
    (id: string, fraction: number) => {
      if (!source || source.id !== id || !source.playback) return;
      const total = source.playback.waveform.duration;
      if (!Number.isFinite(total) || total <= 0) return;
      const nextTime = Math.min(total, Math.max(0, fraction * total));
      source.playback.media.currentTime = nextTime;
      setCurrentTime(nextTime);
    },
    [source],
  );
  const context = useMemo(
    () => ({
      play: async (
        id: string,
        label: string,
        transcript?: string,
        onStarted?: () => void,
      ) => {
        playbackRequest.current++;
        inlineId.current = null;
        // 同一时间至多一个音源：开始试听前暂停整章播放。
        pauseChapterPlayback();
        await playback.play(id, label, transcript, true, onStarted);
      },
      toggle: async (id: string, label: string, transcript?: string) => {
        playbackRequest.current++;
        inlineId.current = null;
        pauseChapterPlayback();
        await playback.toggle(id, label, transcript, true);
      },
      reserveInline: () => {
        const request = ++playbackRequest.current;
        return () => request === playbackRequest.current;
      },
      toggleInline: async (
        id: string,
        label: string,
        onStarted?: () => void,
      ) => {
        const movingToInline = inlineId.current !== id;
        inlineId.current = id;
        pauseChapterPlayback();
        if (movingToInline)
          await playback.play(id, label, undefined, true, onStarted);
        else await playback.toggle(id, label, undefined, true);
      },
      stopInline,
      activeId,
      playingId,
      loadingId,
      errorId,
      inlineErrorId,
      currentTime,
      duration,
      peaks,
      seek,
      stop,
    }),
    [
      playback,
      activeId,
      playingId,
      loadingId,
      errorId,
      inlineErrorId,
      currentTime,
      duration,
      peaks,
      seek,
      stop,
      stopInline,
    ],
  );
  useEffect(
    () => () => {
      playbackRequest.current++;
      void playback.dispose().catch(() => {});
    },
    [playback],
  );
  return <PlayerContext value={context}>{children}</PlayerContext>;
}
