import type { VoiceWaveform } from "./bindings";
import {
  interruptedByPause,
  reportPlaybackError,
  requiresPlaybackGesture,
} from "./media-playback";

export interface PlaybackWaveform {
  duration: number;
  peaks: number[][];
}

export interface VoiceAudioSource {
  id: string;
  label: string;
  transcript?: string;
  playback?: {
    media: HTMLAudioElement;
    waveform: PlaybackWaveform;
    onError: (error: unknown) => void;
    onPlaying: () => void;
  };
}

export interface VoicePlaybackSnapshot {
  source: VoiceAudioSource | null;
  error: boolean;
}

interface PlaybackHost {
  voiceAudioLease(
    id: string,
    playing: boolean,
    lease: string,
  ): Promise<unknown>;
  voiceAudioWaveform(id: string): Promise<VoiceWaveform>;
}

interface Lease {
  id: string;
  token: string;
  releasing?: Promise<void>;
}

function validateWaveform(waveform: VoiceWaveform): PlaybackWaveform {
  if (
    waveform.duration === null ||
    !Number.isFinite(waveform.duration) ||
    waveform.duration <= 0 ||
    waveform.peaks.length === 0
  ) {
    throw new Error("Invalid waveform");
  }
  return {
    duration: waveform.duration,
    peaks: waveform.peaks.map((channel) => {
      if (channel.length === 0) throw new Error("Empty waveform channel");
      return channel.map((peak) => {
        if (peak === null || !Number.isFinite(peak))
          throw new Error("Invalid waveform peak");
        return peak;
      });
    }),
  };
}

/** Owns one audible source and ignores results from superseded requests. */
export class VoicePlayback {
  private request = 0;
  private playback: VoiceAudioSource["playback"];
  private currentLease?: Lease;
  private leases = new Set<Lease>();
  private snapshot: VoicePlaybackSnapshot = { source: null, error: false };
  private host: PlaybackHost;
  private createMedia: (id: string) => HTMLAudioElement;
  private changed: (snapshot: VoicePlaybackSnapshot) => void;

  constructor(
    host: PlaybackHost,
    createMedia: (id: string) => HTMLAudioElement,
    changed: (snapshot: VoicePlaybackSnapshot) => void,
  ) {
    this.host = host;
    this.createMedia = createMedia;
    this.changed = changed;
  }

  private publish(source: VoiceAudioSource | null, error = false): void {
    this.snapshot = { source, error };
    this.changed(this.snapshot);
  }

  private release(lease: Lease): Promise<void> {
    // Keep failed releases so a later stop/play can retry instead of losing ownership.
    lease.releasing ??= this.host
      .voiceAudioLease(lease.id, false, lease.token)
      .then(() => {
        this.leases.delete(lease);
      })
      .finally(() => {
        lease.releasing = undefined;
      });
    return lease.releasing;
  }

  private detachMedia(): void {
    const playback = this.playback;
    this.playback = undefined;
    if (playback) {
      const { media, onError, onPlaying } = playback;
      media.removeEventListener("error", onError);
      media.removeEventListener("playing", onPlaying);
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
  }

  private async clearCurrent(keep?: Lease): Promise<void> {
    this.currentLease = keep;
    this.detachMedia();
    await Promise.all(
      [...this.leases]
        .filter((lease) => lease !== keep)
        .map((lease) => this.release(lease)),
    );
  }

  async play(
    id: string,
    label: string,
    transcript?: string,
    autoplay = false,
    onStarted?: () => void,
    startAt = 0,
  ): Promise<void> {
    const request = ++this.request;
    const source: VoiceAudioSource = { id, label, transcript };
    const held = this.currentLease?.id === id ? this.currentLease : undefined;
    const fail = (fault?: unknown) => {
      if (request !== this.request || this.snapshot.error) return;
      if (fault !== undefined) reportPlaybackError(fault, this.playback?.media);
      // Releasing the last lease would delete a library reference's temporary WAV.
      this.detachMedia();
      this.publish(source, true);
    };
    this.publish(source);
    let waveform: PlaybackWaveform;
    try {
      await this.clearCurrent(held);
      if (request !== this.request) return;
      if (!held) {
        const lease = { id, token: crypto.randomUUID() };
        await this.host.voiceAudioLease(id, true, lease.token);
        this.leases.add(lease);
        if (request !== this.request) {
          await this.release(lease);
          return;
        }
        this.currentLease = lease;
      }
      const result = await this.host.voiceAudioWaveform(id);
      if (request !== this.request) return;
      waveform = validateWaveform(result);
    } catch {
      fail();
      return;
    }
    try {
      const media = this.createMedia(id);
      // A/B comparisons share the same timeline. Seek before the first play.
      if (startAt > 0 && startAt < waveform.duration)
        media.currentTime = startAt;
      const playback = {
        media,
        waveform,
        onError: (error: unknown) =>
          fail(error instanceof Event ? (media.error ?? null) : error),
        onPlaying: () => {
          if (request === this.request && !media.paused) onStarted?.();
        },
      };
      this.playback = playback;
      media.addEventListener("error", playback.onError);
      media.addEventListener("playing", playback.onPlaying);
      this.publish({ ...source, playback });
      if (autoplay) {
        try {
          await media.play();
        } catch (error) {
          // Keep prepared media when a webview requires a fresh click after IPC.
          if (
            !interruptedByPause(media, error) &&
            !requiresPlaybackGesture(error)
          )
            throw error;
        }
      }
    } catch (error) {
      fail(error);
    }
  }

  async stop(): Promise<void> {
    const request = ++this.request;
    this.publish(null);
    try {
      await this.clearCurrent();
    } catch {
      if (request === this.request) this.publish(null, true);
    }
  }

  async toggle(
    id: string,
    label: string,
    transcript?: string,
    autoplay = false,
    onStarted?: () => void,
  ): Promise<void> {
    const { source, error } = this.snapshot;
    if (source?.id !== id || error) {
      return this.play(id, label, transcript, autoplay, onStarted);
    }
    const current = source.playback;
    if (!current) return;
    if (!current.media.paused && !current.media.ended) {
      current.media.pause();
      return;
    }
    try {
      await current.media.play();
    } catch (error) {
      if (!interruptedByPause(current.media, error)) current.onError(error);
    }
  }

  /** Invalidate in-flight work before unmount; no later UI updates are emitted. */
  dispose(): Promise<void> {
    this.request++;
    return this.clearCurrent();
  }
}
