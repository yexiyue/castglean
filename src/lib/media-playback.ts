import { isCancellation } from "@/lib/cancellation";
import { reportFrontendFault } from "@/lib/frontend-log";

/** A pause can reject an outstanding play() before the media ever starts. */
export function interruptedByPause(media: HTMLMediaElement, error: unknown) {
  return (
    media.paused && error instanceof DOMException && error.name === "AbortError"
  );
}

export function requiresPlaybackGesture(error: unknown): boolean {
  return error instanceof DOMException && error.name === "NotAllowedError";
}

// Correlate a native 5xx and the subsequent media error without sending the
// file ID. Each load gets its own nonce, even when retrying the same audio.
export function playbackSource(url: string): string {
  return /^(?:https?:\/\/)?(?:voice|chapter)-audio[.:]/.test(url)
    ? `${url}?playback=${crypto.randomUUID()}`
    : url;
}

export function reportPlaybackError(
  error: unknown,
  media?: HTMLMediaElement | null,
) {
  if (
    requiresPlaybackGesture(error) ||
    isCancellation(error) ||
    (typeof MediaError !== "undefined" &&
      error instanceof MediaError &&
      error.code === MediaError.MEDIA_ERR_ABORTED)
  )
    return;
  const id = /\?playback=([a-f\d-]{36})$/i.exec(media?.src ?? "")?.[1];
  const cause = error ?? new Error("media_error");
  if (id) reportFrontendFault("playback_error", cause, id);
  else reportFrontendFault("playback_error", cause);
}
