import { beforeEach, expect, it, vi } from "vitest";
import { reportFrontendFault } from "@/lib/frontend-log";
import { playbackSource, reportPlaybackError } from "./media-playback";
import { VoicePlayback, type VoicePlaybackSnapshot } from "./voice-playback";

vi.mock("@/lib/frontend-log", () => ({ reportFrontendFault: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
});

function fixture() {
  const host = {
    voiceAudioLease: vi.fn(async () => {}),
    voiceAudioWaveform: vi.fn(async () => ({ duration: 1, peaks: [[1]] })),
  };
  const play = vi.fn(async () => {});
  let snapshot: VoicePlaybackSnapshot;
  const player = new VoicePlayback(
    host,
    () =>
      Object.assign(new EventTarget(), {
        paused: true,
        play,
        pause() {},
        load() {},
        removeAttribute() {},
      }) as unknown as HTMLAudioElement,
    (next) => {
      snapshot = next;
    },
  );
  return { host, player, play, current: () => snapshot.source?.playback };
}

it("does not diagnose rejected voice commands, invalid input or a gesture requirement", async () => {
  const { host, player, play } = fixture();
  host.voiceAudioLease.mockRejectedValueOnce(new Error("lease"));
  await player.play("1", "");
  host.voiceAudioWaveform.mockRejectedValueOnce(new Error("ipc"));
  await player.play("2", "");
  host.voiceAudioWaveform.mockResolvedValueOnce({ duration: 0, peaks: [] });
  await player.play("3", "");
  for (const name of ["NotAllowedError", "AbortError"]) {
    play.mockRejectedValueOnce(new DOMException("", name));
    await player.play("4", "", undefined, true);
  }
  expect(reportFrontendFault).not.toHaveBeenCalled();
});

it("reports only the active voice failure across waveform, play and media callbacks", async () => {
  const { player, play, current } = fixture();
  await player.play("1", "");
  const old = current();
  await player.play("2", "");
  old?.onError(new Error("retired"));
  const active = current();
  const failure = new Error("decode");
  play.mockImplementationOnce(async () => {
    active?.onError(failure);
    throw new Error("play");
  });
  await player.toggle("2", "");
  active?.media.dispatchEvent(new Event("error"));
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "playback_error",
    failure,
  );
});

it("uses a fresh local playback ID without sending the media URL or file ID", () => {
  for (const url of [
    "voice-audio://localhost/private",
    "http://chapter-audio.localhost/private",
  ]) {
    const src = playbackSource(url);
    expect(playbackSource(url)).not.toEqual(src);
    const error = new Error("decode");
    reportPlaybackError(error, { src } as HTMLMediaElement);
    expect(reportFrontendFault).toHaveBeenLastCalledWith(
      "playback_error",
      error,
      new URL(src).searchParams.get("playback"),
    );
  }
  expect(playbackSource("blob:private")).toBe("blob:private");
});

it("aligns original and isolated playback and acknowledges only the active playing event", async () => {
  const { player, current, host } = fixture();
  const heard = vi.fn();
  await player.play("raw", "", undefined, true, heard);
  const stale = current();
  await player.play("voice", "", undefined, true, heard, 0.75);
  const active = current();
  expect(active?.media.currentTime).toBe(0.75);
  expect(heard).not.toHaveBeenCalled();
  Object.assign(stale?.media ?? {}, { paused: false });
  stale?.onPlaying();
  expect(heard).not.toHaveBeenCalled();
  Object.assign(active?.media ?? {}, { paused: false });
  active?.media.dispatchEvent(new Event("playing"));
  expect(heard).toHaveBeenCalledTimes(1);
  await player.stop();
  active?.onPlaying();
  expect(heard).toHaveBeenCalledTimes(1);
  expect(host.voiceAudioLease).toHaveBeenLastCalledWith(
    "voice",
    false,
    expect.any(String),
  );
});
