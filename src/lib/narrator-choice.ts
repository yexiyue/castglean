import type {
  ChapterAudioDeviceChoice,
  ModelEntry,
  VoiceRef,
} from "./bindings";

export function supportsNarration(
  entry: ModelEntry,
  device: ChapterAudioDeviceChoice | null,
) {
  if (!entry.capabilities.preset) return false;
  if (!device) return entry.available_devices.length > 0;
  return entry.available_devices.includes(device === "metal" ? "Metal" : "Cpu");
}

function narratable(
  entries: ModelEntry[],
  device: ChapterAudioDeviceChoice | null,
) {
  return entries.filter((entry) => supportsNarration(entry, device));
}

/** The first ready model in list order. Its default voice narrates a book that has none. */
export function narratorModel(
  entries: ModelEntry[],
  device: ChapterAudioDeviceChoice | null = null,
) {
  return narratable(entries, device).find(
    (entry) => entry.resource === "Ready" && entry.voice_catalog.length > 0,
  );
}

/** What to prepare when nothing can narrate yet: the common Chinese Kokoro first. */
export function modelToPrepare(
  entries: ModelEntry[],
  device: ChapterAudioDeviceChoice | null = null,
) {
  const models = narratable(entries, device);
  return (
    models.find(
      (entry) => entry.backend === "kokoro" && entry.model.includes("zh"),
    ) ??
    models.find((entry) => entry.backend === "kokoro") ??
    models[0]
  );
}

export function defaultNarrator(
  entries: ModelEntry[],
  device: ChapterAudioDeviceChoice | null = null,
): VoiceRef | null {
  const model = narratorModel(entries, device);
  if (!model) return null;
  const voice =
    model.voice_catalog.find((voice) => voice.id === model.default_voice) ??
    model.voice_catalog[0];
  return {
    kind: "preset",
    backend: model.backend,
    model: model.model,
    voice: voice.id,
  };
}
