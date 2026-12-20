import type { ModelEntry } from "@/lib/bindings";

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
