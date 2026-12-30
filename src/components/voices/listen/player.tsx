import { Trans, useLingui } from "@lingui/react/macro";
import { convertFileSrc } from "@tauri-apps/api/core";
import { type ReactNode, useEffect, useState } from "react";
import { AudioSeekBar } from "@/components/audio-seek-bar";
import { PauseIcon, PlayIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { commands } from "@/lib/bindings";
import { playbackSource } from "@/lib/media-playback";
import {
  VoicePlayback,
  type VoicePlaybackSnapshot,
} from "@/lib/voice-playback";
import type { Clip } from "./session";

export function useListenPlayer(ticket: string) {
  const [{ source, error }, setSnapshot] = useState<VoicePlaybackSnapshot>({
    source: null,
    error: false,
  });
  const [player] = useState(
    () =>
      new VoicePlayback(
        {
          voiceAudioLease: (id, playing, token) =>
            commands.listenLease(ticket, id, playing, token),
          voiceAudioWaveform: (id) => commands.listenWaveform(ticket, id),
        },
        (id) => new Audio(playbackSource(convertFileSrc(id, "voice-audio"))),
        setSnapshot,
      ),
  );
  useEffect(
    () => () => {
      void player.dispose().catch(() => {});
    },
    [player],
  );
  const media = source?.playback?.media;
  const [playing, setPlaying] = useState<HTMLAudioElement>();
  useEffect(() => {
    if (!media) return;
    // play() clears paused before a delayed WAV has delivered any samples.
    const sync = () =>
      setPlaying(
        media.paused ||
          media.ended ||
          media.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
          ? undefined
          : media,
      );
    const events = ["playing", "waiting", "pause", "ended", "emptied"];
    for (const event of events) media.addEventListener(event, sync);
    sync();
    return () => {
      for (const event of events) media.removeEventListener(event, sync);
    };
  }, [media]);
  return { player, source, error, playing: !!media && playing === media };
}
export type Player = ReturnType<typeof useListenPlayer>;

function PlayButton({
  player: state,
  label,
  audio,
  alignWith,
  disabled,
}: {
  player: Player;
  label: string;
  audio: string;
  alignWith?: string;
  disabled: boolean;
}) {
  const { source, player, error, playing } = state;
  const current = source?.id === audio;
  function toggle() {
    if (
      alignWith &&
      source?.id === alignWith &&
      source.playback &&
      !source.playback.media.ended
    ) {
      const offset = source.playback.media.currentTime;
      void player.play(audio, label, undefined, true, undefined, offset);
    } else void player.toggle(audio, label, undefined, true);
  }
  return (
    <Button
      data-static-press=""
      variant={current ? "secondary" : "outline"}
      size="sm"
      aria-pressed={current && playing}
      disabled={disabled || (current && !error && !source.playback)}
      onClick={toggle}
    >
      {current && playing ? <PauseIcon /> : <PlayIcon />}
      {label}
    </Button>
  );
}

function PlayPosition({ state }: { state: Player }) {
  const { source, error } = state;
  const playback = source?.playback;
  const [time, setTime] = useState(0);
  useEffect(() => {
    if (!playback) return;
    const { media } = playback;
    const sync = () => setTime(media.currentTime);
    sync();
    media.addEventListener("timeupdate", sync);
    return () => media.removeEventListener("timeupdate", sync);
  }, [playback]);
  if (error)
    return (
      <p role="alert" className="text-xs text-destructive">
        <Trans>播放失败，请重试。</Trans>
      </p>
    );
  if (!playback) return null;
  return (
    <div className="flex min-w-0 items-center gap-2">
      <AudioSeekBar
        inline
        duration={playback.waveform.duration}
        time={time}
        onSeek={(seconds) => {
          playback.media.currentTime = seconds;
          setTime(seconds);
        }}
      />
    </div>
  );
}

export function ClipPlayer({
  clip,
  player,
  disabled,
  children,
}: {
  clip: Clip;
  player: Player;
  disabled: boolean;
  children: ReactNode;
}) {
  const { t } = useLingui();
  const { original, isolated } = clip;
  return (
    <>
      <div className="flex flex-wrap items-center gap-1.5">
        <PlayButton
          label={t`原声`}
          player={player}
          audio={original.audio}
          alignWith={isolated?.audio}
          disabled={disabled}
        />
        {isolated && (
          <PlayButton
            label={t`人声`}
            player={player}
            audio={isolated.audio}
            alignWith={original.audio}
            disabled={disabled}
          />
        )}
        {children}
      </div>
      <PlayPosition state={player} />
    </>
  );
}
