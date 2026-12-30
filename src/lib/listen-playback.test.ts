import { afterEach, expect, it, vi } from "vitest";
import {
  chapterPlaybackIntent,
  claimChapterPlayback,
  releaseChapterPlayback,
} from "./chapter-playback";
import {
  listenPlaybackBlocked,
  onListenPlaybackBlock,
  setListenPlaybackBlocked,
} from "./listen-playback";

afterEach(() => setListenPlaybackBlocked(false));

it("invalidates automatic continuation and releases players before the float opens", () => {
  const audio = { pause: vi.fn() } as unknown as HTMLAudioElement;
  claimChapterPlayback(audio, "book");
  const intent = chapterPlaybackIntent();
  const stopped = vi.fn(() => expect(listenPlaybackBlocked()).toBe(true));
  const unsubscribe = onListenPlaybackBlock(stopped);
  try {
    setListenPlaybackBlocked(true);
    setListenPlaybackBlocked(true);
    expect(chapterPlaybackIntent()).not.toEqual(intent);
    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(stopped).toHaveBeenCalledTimes(1);
    setListenPlaybackBlocked(false);
    expect(listenPlaybackBlocked()).toBe(false);
    expect(stopped).toHaveBeenCalledTimes(1);
    unsubscribe();
    setListenPlaybackBlocked(true);
    expect(stopped).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
    releaseChapterPlayback(audio);
  }
});
