import type {
  ChapterAudioRunView_Serialize,
  ChapterAudioUnitView_Serialize,
  GenerationReport,
} from "./bindings";

// A retake copies the original reports as well as the WAVs. Only new units
// contribute to this run's timings and model counts.
export function generationSummary({
  run,
  units,
}: {
  run: Pick<ChapterAudioRunView_Serialize, "inheritedUnits" | "redoIndexes">;
  units: Pick<
    ChapterAudioUnitView_Serialize,
    "status" | "index" | "model" | "report"
  >[];
}) {
  const redo = run.inheritedUnits ? new Set(run.redoIndexes) : null;
  const reports: GenerationReport[] = [];
  const models = new Map<
    string,
    { id: string; device: string; count: number }
  >();
  let unmeasured = 0;
  for (const unit of units) {
    if (unit.status !== "done" || (redo && !redo.has(unit.index))) continue;
    if (unit.model) {
      const { backend, model, device } = unit.model;
      const id = `${backend}/${model}`;
      const key = `${id}/${device}`;
      models.set(key, { id, device, count: (models.get(key)?.count ?? 0) + 1 });
    }
    if (unit.report) reports.push(unit.report);
    else unmeasured++;
  }
  return { reports, models, unmeasured };
}
