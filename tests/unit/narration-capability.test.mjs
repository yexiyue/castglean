import assert from "node:assert/strict";
import { test } from "vitest";
import { supportsNarration } from "../../src/lib/narrator-choice.ts";

test("the manual narrator picker follows the active device and preset capability", () => {
  const entry = { purpose: "speech", design: null, capabilities: { preset: true }, available_devices: ["Cpu", "Metal"] };
  assert.equal(supportsNarration(entry, "metal"), true);
  assert.equal(supportsNarration({ ...entry, available_devices: ["Cpu"] }, "metal"), false);
  assert.equal(supportsNarration({ ...entry, available_devices: [] }, null), false);
  assert.equal(supportsNarration({ ...entry, capabilities: { preset: false } }, null), false);
});
