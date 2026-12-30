import { describe, expect, it } from "vitest";
import {
  audioFormat,
  cloneProperties,
  durationBucket,
  isCloneEvent,
  setupAuxiliaryModel,
} from "./clone-analytics";

describe("clone telemetry boundary", () => {
  it("only admits aggregate handoff and save failure facts from the main window", () => {
    const handoff = { entry: "setup", source_kind: "mixed", clips: "3_plus" };
    expect(cloneProperties("voice_listen_handoff", handoff)).toMatchObject(
      handoff,
    );
    for (const extra of [
      { ticket: "private" },
      { clips: 8 },
      { source_kind: "device" },
    ])
      expect(
        cloneProperties("voice_listen_handoff", { ...handoff, ...extra }),
      ).toBeNull();
    expect(
      cloneProperties("voice_clone_save_blocked", {
        partial: true,
        reason: "conflict",
      }),
    ).not.toBeNull();
    expect(
      cloneProperties("voice_clone_save_blocked", {
        partial: true,
        reason: "raw error",
      }),
    ).toBeNull();
    expect(
      cloneProperties("voice_reference_transcription_result", {
        outcome: "success",
        mismatch: "unknown",
      }),
    ).toBeNull();
  });

  it("limits setup events to exact model pairs and four disclosed fields", () => {
    const viewed = "setup_auxiliary_model_viewed";
    const requested = "setup_auxiliary_model_requested";
    for (const [id, kind, model] of [
      ["emotion/roberta-multilabel-28-3-classes", "emotion", "roberta"],
      ["wetts/baker-bert", "segmentation", "wetts"],
      ["asr/sensevoice-small-int8", "transcription", "sensevoice"],
      ["asr/qwen3-asr-0.6b", "transcription", "qwen3_asr"],
      ["dialogue/bandit-v2-speech", "dialogue", "bandit_v2"],
    ]) {
      expect(setupAuxiliaryModel(id)).toEqual({ kind, model });
      const fields = { first_run: false, kind, model, ready: false };
      for (const event of [viewed, requested]) {
        expect(isCloneEvent(event)).toBe(true);
        expect(cloneProperties(event, fields)).toEqual({
          ...fields,
          clone_schema: 1,
        });
        for (const invalid of [
          { model: id },
          { model: "other" },
          { kind: kind === "emotion" ? "dialogue" : "emotion" },
          { ready: "false" },
          { first_run: 1 },
          { text: "private" },
          { path: "private" },
        ]) {
          expect(cloneProperties(event, { ...fields, ...invalid })).toBeNull();
        }
      }
      const ready = { ...fields, ready: true };
      expect(cloneProperties(viewed, ready)).toMatchObject(ready);
      expect(cloneProperties(requested, ready)).toBeNull();
    }
    expect(setupAuxiliaryModel("asr/private")).toBeNull();
    expect(setupAuxiliaryModel("voice-analysis/speaker-ecapa")).toBeNull();
  });

  it("accepts only the system category, never details of the output", () => {
    const event = "voice_clone_source_selected";
    const fields = { entry: "library", source_kind: "system" };
    expect(cloneProperties(event, fields)).toEqual({
      ...fields,
      clone_schema: 1,
    });
    for (const key of [
      "app",
      "device",
      "window",
      "url",
      "title",
      "ticket",
      "transcript",
      "audio",
      "error",
    ])
      expect(
        cloneProperties(event, { ...fields, [key]: "private" }),
      ).toBeNull();
    expect(
      cloneProperties(event, { ...fields, source_kind: "system:device" }),
    ).toBeNull();
  });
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
