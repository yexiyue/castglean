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
  type VoiceAudioSource,
  type VoicePlaybackSnapshot,
} from "@/lib/voice-playback";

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
  inlineOwner: string | null;
  inlineError: boolean;
  audio: VoiceAudioSource["playback"];
  reserveInline: () => () => boolean;
  toggleInline: (
    owner: string,
    id: string,
    label: string,
    onStarted?: () => void,
  ) => Promise<void>;
  stopInline: (owner: string) => void;
  stop: () => Promise<void>;
}>({
  play: async () => {},
  toggle: async () => {},
  activeId: null,
  playingId: null,
  loadingId: null,
  inlineOwner: null,
  inlineError: false,
  audio: undefined,
  reserveInline: () => () => false,
  toggleInline: async () => {},
  stopInline: () => {},
  stop: async () => {},
});
export function useVoicePlayer() {
  return useContext(PlayerContext);
}
export function VoicePlayerProvider({ children }: { children: ReactNode }) {
  // The same asset can appear in several messages. Only the initiating
  // control owns the active player and may stop it on unmount.
  const ownerRef = useRef<string | null>(null);
  const [{ source, error, inlineOwner }, setSnapshot] = useState<
    VoicePlaybackSnapshot & { inlineOwner: string | null }
  >({ source: null, error: false, inlineOwner: null });
  const [playback] = useState(
    () =>
      new VoicePlayback(
        commands,
        (id) => new Audio(convertFileSrc(id, "voice-audio")),
        (next) => setSnapshot({ ...next, inlineOwner: ownerRef.current }),
      ),
  );
  const playbackRequest = useRef(0);
  const media = source?.playback?.media;
  const [playingMedia, setPlayingMedia] = useState<HTMLAudioElement | null>(
    null,
  );
  useEffect(() => {
    if (!media) {
      setPlayingMedia(null);
      return;
    }
    const sync = () =>
      setPlayingMedia(media.paused || media.ended ? null : media);
    const events = ["play", "pause", "ended", "error", "emptied"];
    for (const event of events) media.addEventListener(event, sync);
    sync();
    return () => {
      for (const event of events) media.removeEventListener(event, sync);
    };
  }, [media]);
  const activeId = source?.id ?? null;
  const playingId =
    !error && media && playingMedia === media ? source.id : null;
  const loadingId = !error && source && !source.playback ? source.id : null;
  const audio = source?.playback;
  const stop = useCallback(() => {
    playbackRequest.current++;
    ownerRef.current = null;
    return playback.stop();
  }, [playback]);
  const stopInline = useCallback(
    (owner: string) => {
      if (ownerRef.current !== owner) return;
      ownerRef.current = null;
      void playback.stop();
    },
    [playback],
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
        ownerRef.current = null;
        // 同一时间至多一个音源：开始试听前暂停整章播放。
        pauseChapterPlayback();
        await playback.play(id, label, transcript, true, onStarted);
      },
      toggle: async (id: string, label: string, transcript?: string) => {
        playbackRequest.current++;
        ownerRef.current = null;
        pauseChapterPlayback();
        await playback.toggle(id, label, transcript, true);
      },
      reserveInline: () => {
        const request = ++playbackRequest.current;
        return () => request === playbackRequest.current;
      },
      toggleInline: async (
        owner: string,
        id: string,
        label: string,
        onStarted?: () => void,
      ) => {
        const sameOwner = ownerRef.current === owner;
        ownerRef.current = owner;
        pauseChapterPlayback();
        if (sameOwner) {
          return playback.toggle(id, label, undefined, true, onStarted);
        }
        return playback.play(id, label, undefined, true, onStarted);
      },
      stopInline,
      activeId,
      playingId,
      loadingId,
      inlineOwner,
      inlineError: error,
      audio,
      stop,
    }),
    [
      playback,
      activeId,
      playingId,
      loadingId,
      inlineOwner,
      error,
      audio,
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
