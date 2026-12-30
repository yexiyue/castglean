// UI helpers adapted from waves-cn (MIT); WaveSurfer 8 owns the waveform and plugins.
// https://github.com/Ziane-Badreddine/waves-cn
import { useCallback, useEffect, useRef, useState } from "react";
import WaveSurfer from "wavesurfer.js";
import Hover from "wavesurfer.js/dist/plugins/hover.esm.js";
import { listenPlaybackBlocked } from "./listen-playback";
import { interruptedByPause, requiresPlaybackGesture } from "./media-playback";

// Canvas colors need computed values; HTML hover labels accept CSS variables.
function waveColors() {
  const style = getComputedStyle(document.documentElement);
  return {
    waveColor: style.getPropertyValue("--muted-foreground").trim(),
    progressColor: style.getPropertyValue("--primary").trim(),
  };
}

export interface WavePlayerOptions {
  src: string;
  media: HTMLAudioElement;
  peaks: number[][];
  duration: number;
  onError: (error: unknown) => void;
}

export function useWavePlayer({
  src,
  media,
  peaks,
  duration,
  onError,
}: WavePlayerOptions) {
  const reportError = useCallback(
    (error: unknown) => {
      if (!interruptedByPause(media, error)) onError(error);
    },
    [media, onError],
  );
  const container = useRef<HTMLDivElement>(null);
  const wavesurfer = useRef<WaveSurfer | null>(null);
  const [isReady, setIsReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [volume, setVolumeState] = useState(0.8);
  const [isMuted, setIsMuted] = useState(false);
  const [rate, setRateState] = useState(1);

  useEffect(() => {
    if (!container.current) return;
    const ws = WaveSurfer.create({
      container: container.current,
      url: src,
      media,
      peaks,
      duration,
      ...waveColors(),
      height: 48,
      barWidth: 2,
      barGap: 2,
      barRadius: 2,
      cursorWidth: 0,
      dragToSeek: true,
      // Fresh plugin per instance, including React StrictMode effect replay.
      plugins: [
        Hover.create({
          lineColor: "var(--primary)",
          labelColor: "var(--popover-foreground)",
          labelBackground: "var(--popover)",
          labelSize: 11,
        }),
      ],
    });
    wavesurfer.current = ws;
    const observer = new MutationObserver(() => ws.setOptions(waveColors()));
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
    ws.setVolume(0.8);
    const unsubscribe = [
      ws.on("ready", () => {
        setIsReady(true);
        setCurrentTime(ws.getCurrentTime());
        if (listenPlaybackBlocked()) return;
        void ws.play().catch((error) => {
          // A webview can require a fresh click after loading the waveform.
          if (!requiresPlaybackGesture(error)) reportError(error);
        });
      }),
      ws.on("play", () => setIsPlaying(true)),
      ws.on("pause", () => setIsPlaying(false)),
      ws.on("finish", () => setIsPlaying(false)),
      ws.on("timeupdate", setCurrentTime),
      ws.on("error", reportError),
    ];
    return () => {
      observer.disconnect();
      for (const stop of unsubscribe) stop();
      ws.destroy();
      wavesurfer.current = null;
    };
  }, [src, media, peaks, duration, reportError]);

  const togglePlay = useCallback(() => {
    if (listenPlaybackBlocked()) return;
    void wavesurfer.current?.playPause().catch(reportError);
  }, [reportError]);
  const restart = useCallback(() => {
    if (listenPlaybackBlocked()) return;
    wavesurfer.current?.setTime(0);
    void wavesurfer.current?.play().catch(reportError);
  }, [reportError]);
  const seek = useCallback((fraction: number) => {
    wavesurfer.current?.seekTo(Math.min(1, Math.max(0, fraction)));
  }, []);
  const setVolume = useCallback((next: number) => {
    const value = Math.min(1, Math.max(0, next));
    setVolumeState(value);
    setIsMuted(false);
    wavesurfer.current?.setMuted(false);
    wavesurfer.current?.setVolume(value);
  }, []);
  const toggleMute = () => {
    const next = !isMuted;
    setIsMuted(next);
    wavesurfer.current?.setMuted(next);
  };
  const setRate = (next: number) => {
    setRateState(next);
    wavesurfer.current?.setPlaybackRate(next, true);
  };
  return {
    container,
    isReady,
    isPlaying,
    currentTime,
    progress: duration > 0 ? currentTime / duration : 0,
    volume,
    isMuted,
    rate,
    togglePlay,
    restart,
    seek,
    setVolume,
    toggleMute,
    setRate,
  };
}
