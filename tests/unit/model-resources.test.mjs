import { expect, test } from "vitest";
import {
  modelCategory,
  designEngines,
} from "../../src/lib/models.ts";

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
