import { expect, it } from "vitest";
import { generationSummary } from "./generation-report";

const model = { backend: "kokoro", model: "1.1", device: "cpu" };
const report = {
  toneSkip: null,
  wetts: 1,
  fallback: 0,
  rulesOnly: false,
  classified: 0,
  classificationFailed: 0,
  annotated: 0,
  explicit: 0,
  directed: 0,
  loadMs: 1,
  synthMs: 2,
  audioMs: 3,
};
const done = { index: 0, model, report, status: "done" } as const;
it("counts only newly synthesized units in a retake", () => {
  const summary = generationSummary({
    run: { inheritedUnits: 1, redoIndexes: [1, 2] },
    units: [
      done,
      { ...done, index: 1, report: { ...report, wetts: 0, fallback: 1 } },
      { ...done, index: 2, status: "pending" },
    ],
  });
  expect(summary.reports).toMatchObject([{ wetts: 0, fallback: 1 }]);
  expect([...summary.models.values()]).toEqual([
    { id: "kokoro/1.1", device: "cpu", count: 1 },
  ]);
});
it("keeps historical audio without measuring it and separates devices", () => {
  const summary = generationSummary({
    run: { inheritedUnits: 0, redoIndexes: [] },
    units: [
      done,
      { ...done, index: 1, model: { ...model, device: "metal" }, report: null },
      { ...done, index: 2, status: "failed" },
    ],
  });
  expect(summary.unmeasured).toBe(1);
  expect(summary.reports).toEqual([report]);
  expect(summary.models.size).toBe(2);
});
