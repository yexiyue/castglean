import assert from "node:assert/strict";
import { test } from "vitest";
import { defaultNarrator, modelToPrepare, narratorModel } from "../../src/lib/narrator-choice.ts";

const ready = (overrides) => ({
  backend: "qwen", model: "qwen3-tts", name: "", compiled_devices: ["Cpu"], available_devices: ["Cpu"],
  voice_catalog: [{ id: "vivid" }, { id: "calm" }], default_voice: "calm",
  capabilities: { preset: true }, resource: "Ready", unavailable_reason: null, ...overrides,
});
const kokoro = ready({
  backend: "kokoro", model: "1.1-zh-g2pw", available_devices: ["Cpu", "Metal"],
  voice_catalog: [{ id: "zf_001" }], default_voice: "zf_001",
});

test("the default narrator is the first ready model in list order, voicing its own default voice", () => {
  const entries = [ready({}), kokoro, ready({})];
  assert.deepEqual(defaultNarrator(entries), { kind: "preset", backend: "qwen", model: "qwen3-tts", voice: "calm" });
  assert.equal(narratorModel(entries), entries[0]);
});

test("a default voice missing from the catalog falls back to the first voice; nothing ready means no default", () => {
  assert.equal(defaultNarrator([ready({ default_voice: "gone" })]).voice, "vivid");
  assert.equal(defaultNarrator([ready({ resource: "Downloading" }), ready({ voice_catalog: [] })]), null);
  assert.equal(narratorModel([]), undefined);
});

test("the chosen device narrows which models can narrate", () => {
  assert.deepEqual(defaultNarrator([ready({}), kokoro], "metal"), {
    kind: "preset", backend: "kokoro", model: "1.1-zh-g2pw", voice: "zf_001",
  });
  assert.equal(defaultNarrator([ready({})], "metal"), null);
  assert.equal(modelToPrepare([ready({}), kokoro], "metal"), kokoro);
});

test("preparation prefers the Chinese Kokoro, then any Kokoro, before it is ready", () => {
  const downloading = ready({ ...kokoro, resource: "Downloading" });
  assert.equal(modelToPrepare([ready({}), downloading]), downloading);
  const englishKokoro = ready({ backend: "kokoro", model: "1.1-en-g2pw" });
  assert.equal(modelToPrepare([ready({}), englishKokoro]), englishKokoro);
  assert.equal(modelToPrepare([ready({ capabilities: { preset: false } })]), undefined);
});
