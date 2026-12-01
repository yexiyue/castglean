/** A pause can reject an outstanding play() before the media ever starts. */
export function interruptedByPause(media: HTMLMediaElement, error: unknown) {
  return (
    media.paused && error instanceof DOMException && error.name === "AbortError"
  );
}
