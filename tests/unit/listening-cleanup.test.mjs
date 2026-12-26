import { expect, it, vi } from "vitest";
import {
  claimChapterPlayback,
  cleanIdleRecordings,
  prepareChapterPlayback,
  releaseChapterPlayback,
} from "../../src/lib/chapter-playback";

it("rejects stale cleanup during a handoff and protects the new session", async () => {
  const barrier = Promise.withResolvers();
  const started = prepareChapterPlayback(() => barrier.promise);
  const clean = vi.fn(async () => 0);
  await expect(cleanIdleRecordings(undefined, clean)).rejects.toBe("conflict");
  const audio = { pause: vi.fn() };
  claimChapterPlayback(audio, "new");
  barrier.resolve(true);
  await started;
  try {
    await expect(cleanIdleRecordings("old", clean)).rejects.toBe("conflict");
    expect(clean).not.toHaveBeenCalled();
    await expect(cleanIdleRecordings("new", clean)).resolves.toBe(0);
  } finally {
    releaseChapterPlayback(audio);
  }
});

it("holds new playback until the host finishes cleanup, including rollback", async () => {
  const barrier = Promise.withResolvers();
  const cleaning = cleanIdleRecordings(undefined, () => barrier.promise);
  const start = vi.fn(async () => true);
  const pending = prepareChapterPlayback(start);
  expect(start).not.toHaveBeenCalled();
  barrier.reject("conflict");
  await expect(cleaning).rejects.toBe("conflict");
  await expect(pending).resolves.toBe(true);
  expect(start).toHaveBeenCalledOnce();
});
