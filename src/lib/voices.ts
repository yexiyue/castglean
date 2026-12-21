import type {
  ModelEntry,
  VoiceTaskSnapshot_Serialize as VoiceTaskSnapshot,
} from "@/lib/bindings";

/** 应用 IPC 的接收形态；不把反序列化输入形态混入界面状态。 */
export type {
  LibraryVoice_Serialize as LibraryVoice,
  VoiceError_Serialize as VoiceError,
  VoiceImportPreview_Serialize as VoiceImportPreview,
  VoiceInventory_Serialize as VoiceInventory,
  VoiceTaskSnapshot_Serialize as VoiceTaskSnapshot,
} from "@/lib/bindings";

/** Keep the same localized duration and file size in both the list and inspector. */
export function voiceRecordingSummary(
  voice: { duration?: number | null; bytes?: number | null },
  locale: string,
): string {
  const { duration, bytes } = voice;
  const fields: string[] = [];
  if (duration != null && Number.isFinite(duration) && duration >= 0)
    fields.push(
      duration.toLocaleString(locale, {
        style: "unit",
        unit: "second",
        maximumFractionDigits: 1,
      }),
    );
  if (bytes != null && Number.isFinite(bytes) && bytes >= 0)
    fields.push(
      `${(bytes / 1024).toLocaleString(locale, { maximumFractionDigits: 1 })} KiB`,
    );
  return fields.join(" · ");
}

/** Resolve display collisions once, before searching or paging a model's voices. */
export function presetVoiceCatalog(entries: ModelEntry[]) {
  return entries.flatMap((model) => {
    const count = new Map<string, number>();
    const keyOf = (name: string) => name.trim().normalize("NFKC").toLowerCase();
    for (const { name } of model.voice_catalog) {
      const key = keyOf(name);
      count.set(key, (count.get(key) ?? 0) + 1);
    }
    return model.voice_catalog.map((voice) => ({
      ...voice,
      model,
      key: JSON.stringify([model.backend, model.model, voice.id]),
      showId: (count.get(keyOf(voice.name)) ?? 0) > 1,
    }));
  });
}

export type VoiceImportCounts = Record<
  VoiceTaskSnapshot["items"][number]["status"],
  number
>;

/** 导入逐项结果的计数。失败、取消和未执行仍需用户处理；主动跳过不算。 */
export function voiceImportOutcome(task: VoiceTaskSnapshot) {
  const counts = {
    Imported: 0,
    AlreadyPresent: 0,
    Skipped: 0,
    Failed: 0,
    Cancelled: 0,
    NotAttempted: 0,
  };
  for (const item of task.items) counts[item.status]++;
  const unfinished = counts.Failed + counts.Cancelled + counts.NotAttempted;
  return {
    counts,
    unfinished,
    settled:
      unfinished === 0 &&
      task.error == null &&
      task.items.every((item) => !item.error),
  };
}

/** 导入已结束且没有需要处理的项目：页面不留完成记录，由顶部提示回执。 */
export function voiceImportSettled(task: VoiceTaskSnapshot) {
  return (
    task.kind === "Import" &&
    task.state === "Completed" &&
    voiceImportOutcome(task).settled
  );
}

export type VoiceImportReceipt = {
  id: number;
  imported: number;
  present: number;
};

/** 事件和读取快照共用序号判定。初始快照只恢复任务，不补发成功提示。 */
export function mergeVoiceTransfers(
  known: Map<number, VoiceTaskSnapshot>,
  updates: readonly VoiceTaskSnapshot[],
  dismissed: ReadonlySet<number>,
  primed: boolean,
): VoiceImportReceipt[] {
  const receipts: VoiceImportReceipt[] = [];
  for (const task of updates) {
    const previous = known.get(task.id);
    if (
      dismissed.has(task.id) ||
      (previous && task.sequence <= previous.sequence)
    )
      continue;
    known.set(task.id, task);
    if (!primed || task.kind !== "Import" || task.state !== "Completed")
      continue;
    if (previous && voiceImportSettled(previous)) continue;
    const { settled, counts } = voiceImportOutcome(task);
    if (settled && counts.Imported + counts.AlreadyPresent > 0) {
      receipts.push({
        id: task.id,
        imported: counts.Imported,
        present: counts.AlreadyPresent,
      });
    }
  }
  return receipts;
}
