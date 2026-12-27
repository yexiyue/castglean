import { commands } from "./bindings";
import type { PlaybackUnit } from "./chapter-playback";
import { currentCloneEpoch } from "./telemetry";

type Point = {
  unitIndex: number;
  mediaId: string;
  position: number;
  at: number;
  wall: number;
  rate: number;
};

export type ClonePlaybackEvent =
  | "confirmed"
  | "progress"
  | "waiting"
  | "playing"
  | "seeking"
  | "beforeSeek"
  | "finish";

// One chapter playback can cross many media files. Only a confirmed play()
// (or a successful takeover) arms the clock for the next file.
export class CloneListening {
  private confirmed = false;
  private waiting = false;
  private previous?: Point;
  private epoch = currentCloneEpoch();
  private session?: string;
  private sequence = 0;

  constructor(readonly runId: string) {}

  interrupt() {
    this.previous = undefined;
  }

  observe(
    event: ClonePlaybackEvent,
    audio: HTMLAudioElement,
    unit: PlaybackUnit | null,
  ) {
    if (event === "confirmed") this.confirmed = true;
    if (!this.confirmed) return;
    if (event === "finish") this.confirmed = false;
    if (event === "waiting") this.waiting = true;
    if (event === "playing" || event === "confirmed") this.waiting = false;

    const epoch = currentCloneEpoch();
    const previous = this.previous;
    this.interrupt();
    // A disconnect cuts the interval. The same consent epoch can resume
    // without producing a second coverage check for the chapter.
    if (epoch === null && globalThis.navigator?.onLine === false) return;
    const changed = epoch !== this.epoch;
    if (changed) {
      this.epoch = epoch;
      this.session = undefined;
      this.sequence = 0;
    }
    const rate = audio.playbackRate;
    if (
      epoch === null ||
      this.waiting ||
      event === "seeking" ||
      audio.seeking ||
      audio.muted ||
      audio.volume === 0 ||
      !unit?.mediaId ||
      unit.status !== "done" ||
      unit.pauseAfter != null ||
      unit.durationMs == null ||
      unit.durationMs <= 0 ||
      !Number.isFinite(unit.durationMs) ||
      !Number.isFinite(audio.currentTime) ||
      audio.currentTime < 0 ||
      !Number.isFinite(rate) ||
      rate < 0.25 ||
      rate > 4
    )
      return;

    // Frame-derived WAV durations can end between integer milliseconds.
    const position = Math.min(unit.durationMs, audio.currentTime * 1000);
    const point = {
      unitIndex: unit.index,
      mediaId: unit.mediaId,
      position,
      at: performance.now(),
      wall: Date.now(),
      rate,
    };
    // A final timeupdate can already have paused=true. Consume the last
    // interval once, even if pause and ended both follow it.
    if (
      this.confirmed &&
      !audio.paused &&
      !audio.ended &&
      event !== "beforeSeek"
    )
      this.previous = point;
    if (
      changed ||
      !previous ||
      previous.unitIndex !== point.unitIndex ||
      previous.mediaId !== point.mediaId ||
      previous.rate !== rate
    )
      return;

    const elapsed = point.at - previous.at;
    const advance = position - previous.position;
    // A real seek discards the anchor first. A stale position must not
    // reopen an already reported range on the next callback.
    if (advance < 0 && this.previous) {
      this.previous = previous;
      return;
    }
    // Some platforms stop the monotonic clock during system sleep.
    if (
      elapsed <= 0 ||
      elapsed > 2000 ||
      Math.abs(point.wall - previous.wall - elapsed) > 100 ||
      advance <= 0 ||
      Math.abs(advance - elapsed * rate) > 100
    )
      return;
    const elapsedMs = Math.min(elapsed, advance / rate);
    try {
      this.session ??= crypto.randomUUID();
      void commands
        .recordCloneListening({
          session: this.session,
          sequence: ++this.sequence,
          runId: this.runId,
          mediaId: point.mediaId,
          unitIndex: point.unitIndex,
          startMs: previous.position,
          endMs: position,
          elapsedMs,
          endedAt: point.wall,
          rate,
        })
        .catch(() => {});
    } catch {
      // Local-only evidence. Never log identifiers, retry or block playback.
    }
  }
}
