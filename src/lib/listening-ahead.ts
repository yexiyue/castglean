import {
  type ListeningBatch_Serialize as Batch,
  type ChapterAudioMode,
  type Configuration,
  commands,
} from "./bindings";
import { startListeningRange } from "./listening-batch-start";

// Session-only context of the selected assistant. Book preferences live in the host.
const configurations = new Map<string, Configuration | null>();
const suspended = new Set<string>();

export function setPreparationContext(
  projectId: string,
  configuration: Configuration | null,
) {
  configurations.set(projectId, configuration);
}
export function suspendPreparation(projectId: string) {
  suspended.add(projectId);
}
export function stopListeningBatch(projectId: string, batchId: string) {
  suspendPreparation(projectId);
  return commands.listeningBatchStop(projectId, batchId);
}

export async function resumeListeningBatch(
  projectId: string,
  batchId: string,
  configuration: Configuration | null,
) {
  const batch = await commands.listeningBatchResume(
    projectId,
    batchId,
    configuration,
  );
  preferencesChanged(projectId);
  return batch;
}

export function preferencesChanged(projectId: string) {
  suspended.delete(projectId);
  window.dispatchEvent(
    new CustomEvent("listening-ahead", { detail: projectId }),
  );
}

export function missingWindow(
  chapters: { id: string }[],
  current: string,
  count: number,
  playable: string[],
  batch: Batch | null,
) {
  const index = chapters.findIndex((c) => c.id === current);
  if (index < 0 || !Number.isInteger(count) || count < 1 || count > 20) return;
  const window = chapters.slice(index + 1, index + 1 + count);
  const covered = new Set([
    ...playable,
    ...(batch?.chapters.map((item) => item.chapterId) ?? []),
  ]);
  const first = window.findIndex((c) => !covered.has(c.id));
  if (first < 0) return;
  let last = window.length - 1;
  while (last > first && covered.has(window[last].id)) last--;
  return { chapterId: window[first].id, count: last - first + 1 };
}

export async function prepareAhead(
  projectId: string,
  chapterId: string,
  mode: ChapterAudioMode,
  allowed: () => boolean,
) {
  const cancelled = () => suspended.has(projectId) || !allowed();
  if (cancelled()) return;
  const count = await commands.listeningAhead(projectId);
  if (!count || cancelled()) return;
  const [book, library, batch, settings] = await Promise.all([
    commands.localProjectSnapshot(projectId),
    commands.listeningLibrary(projectId, mode),
    commands.listeningBatchStatus(projectId, null),
    commands.bookAudioSettings(projectId, null),
  ]);
  if (
    cancelled() ||
    book.id !== projectId ||
    count !== library.ahead ||
    (settings.preferences.mode ?? "narrator") !== mode
  )
    return;
  if (
    batch &&
    (batch.status === "stopped" ||
      batch.status === "interrupted" ||
      (batch.status === "running" && batch.mode !== mode))
  )
    return;
  const active =
    batch?.mode === mode && batch.status === "running" ? batch : null;
  const range = missingWindow(
    book.chapters,
    chapterId,
    count,
    library.playable,
    active,
  );
  if (!range) return;
  if (active) {
    await commands.listeningBatchEdit(projectId, active.id, {
      kind: "append",
      ...range,
    });
  } else {
    await startListeningRange({
      projectId,
      firstChapterId: range.chapterId,
      target: { kind: "prepare_range", count: range.count },
      narrator: settings.preferences.voice,
      configuration: configurations.get(projectId) ?? null,
    });
  }
}

// Generation priority is independent of narrative order. Never infer a
// successor from mutable queue indices, even for an explicit "generate next".
export async function nextListeningChapter(
  projectId: string,
  chapterId: string,
) {
  const book = await commands.localProjectSnapshot(projectId);
  const index = book.chapters.findIndex((item) => item.id === chapterId);
  return index >= 0 && book.id === projectId
    ? book.chapters[index + 1]?.id
    : undefined;
}

export async function preparedSuccessor(
  projectId: string,
  chapterId: string,
  mode: ChapterAudioMode,
) {
  if (suspended.has(projectId) || !(await commands.listeningAhead(projectId)))
    return;
  const [settings, batch, id] = await Promise.all([
    commands.bookAudioSettings(projectId, null),
    commands.listeningBatchStatus(projectId, null),
    nextListeningChapter(projectId, chapterId),
  ]);
  if (
    !id ||
    !batch ||
    batch.mode !== mode ||
    settings.preferences.playback === "chapter" ||
    suspended.has(projectId)
  )
    return;
  const index = batch.chapters.findIndex(
    (item) => item.chapterId === id && item.stage !== "failed",
  );
  const item = batch.chapters[index];
  if (!item) return;
  // The last clip can commit between chapterAudioNext and the batch read.
  const ready =
    item.runId && (item.stage === "completed" || item.stage === "reused");
  if (batch.status === "running" || (batch.status === "finished" && ready))
    return { batchId: batch.id, index, chapterId: id };
}
