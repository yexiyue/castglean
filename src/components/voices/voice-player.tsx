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
  listenPlaybackBlocked,
  onListenPlaybackBlock,
} from "@/lib/listen-playback";
import { playbackSource } from "@/lib/media-playback";
import {
  type VoiceAudioSource,
  VoicePlayback,
  type VoicePlaybackSnapshot,
} from "@/lib/voice-playback";

const PlayerContext = createContext<{
  suspendForRecording: () => () => void;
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
  reservePlayback: () => () => boolean;
  toggleInline: (
    owner: string,
    id: string,
    label: string,
    onStarted?: () => void,
  ) => Promise<void>;
  stopInline: (owner: string) => void;
  stop: () => Promise<void>;
}>({
  suspendForRecording: () => () => {},
  play: async () => {},
  toggle: async () => {},
  activeId: null,
  playingId: null,
  loadingId: null,
  inlineOwner: null,
  inlineError: false,
  audio: undefined,
  reservePlayback: () => () => false,
  toggleInline: async () => {},
  stopInline: () => {},
  stop: async () => {},
});
// An unclaimed temporary WAV has no player lease. Releasing a fresh token
// permits host cleanup without touching the token of any other consumer.
export async function discardUnusedAudio(id: string) {
  await commands
    .voiceAudioLease(id, false, crypto.randomUUID())
    .catch(() => {});
}

export function useVoicePlayer() {
  const player = useContext(PlayerContext);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useMemo(
    () => ({
      ...player,
      async playReference(
        id: string,
        label: string,
        transcript?: string,
        onResolved?: (audio: string) => void,
      ) {
        const current = player.reservePlayback();
        let audio: string;
        try {
          audio = await commands.voiceReferenceAudio(id);
        } catch (error) {
          if (mounted.current && current()) throw error;
          return;
        }
        if (!mounted.current || !current()) {
          await discardUnusedAudio(audio);
          return;
        }
        onResolved?.(audio);
        await player.play(audio, label, transcript);
      },
    }),
    [player],
  );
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
        (id) => new Audio(playbackSource(convertFileSrc(id, "voice-audio"))),
        (next) => setSnapshot({ ...next, inlineOwner: ownerRef.current }),
      ),
  );
  const playbackRequest = useRef(0);
  const captureLock = useRef<symbol | null>(null);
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
  useEffect(() => onListenPlaybackBlock(stop), [stop]);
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
      suspendForRecording: () => {
        const key = Symbol();
        captureLock.current = key;
        return () => {
          if (captureLock.current === key) captureLock.current = null;
        };
      },
      play: async (
        id: string,
        label: string,
        transcript?: string,
        onStarted?: () => void,
      ) => {
        if (captureLock.current || listenPlaybackBlocked()) return;
        playbackRequest.current++;
        ownerRef.current = null;
        // 同一时间至多一个音源：开始试听前暂停整章播放。
        pauseChapterPlayback();
        await playback.play(id, label, transcript, true, onStarted);
      },
      toggle: async (id: string, label: string, transcript?: string) => {
        if (captureLock.current || listenPlaybackBlocked()) return;
        playbackRequest.current++;
        ownerRef.current = null;
        pauseChapterPlayback();
        await playback.toggle(id, label, transcript, true);
      },
      reservePlayback: () => {
        const request = ++playbackRequest.current;
        return () =>
          request === playbackRequest.current && !listenPlaybackBlocked();
      },
      toggleInline: async (
        owner: string,
        id: string,
        label: string,
        onStarted?: () => void,
      ) => {
        if (captureLock.current || listenPlaybackBlocked()) return;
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
