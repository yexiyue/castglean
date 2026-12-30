import { expect, test } from "vitest";
import {
  modelCategory,
  designEngines,
  transcriptionModels,
} from "../../src/lib/models.ts";

const missing = { Missing: { missing_bytes: 1000 } };
const asr = (model, resource) => ({
  purpose: "asr", backend: "asr", model, resource, available_devices: ["Cpu"],
});

test.each([
  [missing, missing, "sensevoice-small-int8"],
  ["Ready", missing, "qwen3-asr-0.6b"],
  [missing, "Ready", "sensevoice-small-int8"],
  ["Ready", "Ready", "qwen3-asr-0.6b"],
  [{ Failed: { error: "Network" } }, { Downloading: {} }, "sensevoice-small-int8"],
])("one setup and import row for Qwen %j and SenseVoice %j", (q, s, expected) => {
  const qwen = asr("qwen3-asr-0.6b", q);
  const senseVoice = asr("sensevoice-small-int8", s);
  for (const entries of [[qwen, senseVoice], [senseVoice, qwen]]) {
    const models = transcriptionModels(entries);
    expect(models.recommended.model).toBe(expected);
    expect(models.recommended.resource === "Ready").toBe(q === "Ready" || s === "Ready");
    expect(models.qwen).toBe(qwen);
    expect(models.senseVoice).toBe(senseVoice);
  }
});

test("transcription ignores unrelated, absent and unsupported catalog entries", () => {
  const qwen = asr("qwen3-asr-0.6b", missing);
  const senseVoice = asr("sensevoice-small-int8", "Ready");
  const unavailable = { ...senseVoice, available_devices: [] };
  expect(transcriptionModels([]).recommended).toBeUndefined();
  expect(transcriptionModels([unavailable, { ...qwen, purpose: "speech" }]).recommended).toBeUndefined();
  expect(transcriptionModels([unavailable, qwen]).recommended).toBe(qwen);
  expect(transcriptionModels([senseVoice]).recommended).toBe(senseVoice);
});

test("purpose determines catalog scope independently of backend", () => {
  for (const purpose of ["emotion", "asr", "voice_analysis"])
    expect(
      modelCategory({ purpose, backend: "new-backend", design: null }),
    ).toBe("analysis");
  expect(
    modelCategory({ purpose: "speech", backend: "emotion", design: null }),
  ).toBe("speech");
  expect(
    modelCategory({
      purpose: "design",
      backend: "design",
      design: { id: "designer" },
    }),
  ).toBe("design");
});

test("outer resource governs design readiness and remaining bytes on every event", () => {
  const design = { text_max_chars: 120 };
  const entry = {
    purpose: "design",
    backend: "design",
    model: "designer",
    name: "Designer",
    available_devices: ["Cpu"],
    design,
  };
  for (const [resource, missing_bytes] of [
    [{ Missing: { missing_bytes: null } }, null],
    [{ Downloading: { total_bytes: 1000, downloaded_bytes: 200 } }, 800],
    [{ Paused: { total_bytes: null, downloaded_bytes: 250 } }, null],
    [{ Failed: { error: "Network", missing_bytes: 500 } }, 500],
    ["Ready", 0],
  ]) {
    expect(designEngines([{...entry, resource}])).toEqual([
      { ...design, id: entry.model, name: entry.name, devices: entry.available_devices, resource, ready: resource === "Ready", missing_bytes },
    ]);
  }
});
