import { describe, expect, it } from "vitest";
import {
  cloneProperties,
  durationBucket,
  audioFormat,
} from "./clone-analytics";

describe("clone telemetry boundary", () => {
  it("rejects extra private fields, free text and accidental identifiers", () => {
    const event = "voice_reference_ready";
    const fields = {
      source_kind: "mic",
      edited: true,
      quality: "good",
      text_source: "script",
    };
    expect(cloneProperties(event, fields)).toEqual({
      ...fields,
      clone_schema: 1,
    });
    for (const key of [
      "audio",
      "path",
      "text",
      "script",
      "distinct_id",
      "name",
      "device",
      "error",
      "clone_schema",
      "source",
    ]) {
      expect(
        cloneProperties(event, { ...fields, [key]: "private" }),
      ).toBeNull();
    }
    expect(
      cloneProperties(event, { ...fields, source_kind: "external microphone" }),
    ).toBeNull();
    expect(
      cloneProperties("voice_recording_restarted", { message: "raw failure" }),
    ).toBeNull();
    expect(cloneProperties("voice_unknown", {})).toBeNull();
    expect(
      cloneProperties("setup_completed", {
        action: "finish",
        speech_models_ready: -1,
        first_run: true,
        llm_configured: true,
      }),
    ).toBeNull();
  });
  it("maps duration boundaries and never forwards filenames", () => {
    expect([null, NaN, -1, 0, 2.9, 3, 10, 30, 60].map(durationBucket)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "lt3",
      "lt3",
      "3_10",
      "10_30",
      "30_60",
      "gte60",
    ]);
    expect(audioFormat("my voice.M4A")).toBe("m4a");
    expect(audioFormat("my voice.private")).toBe("other");
  });
});
