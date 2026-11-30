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

export function narratorModel(
  entries: ModelEntry[],
  readyOnly: boolean,
  device: ChapterAudioDeviceChoice | null = null,
) {
  const models = entries.filter(
    (entry) =>
      supportsNarration(entry, device) &&
      (!readyOnly ||
        (entry.resource === "Ready" && entry.voice_catalog.length > 0)),
  );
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
  const model = narratorModel(entries, true, device);
  if (!model) return null;
  const voice =
    model.voice_catalog.find((voice) => voice.id === "zf_001") ??
    model.voice_catalog[0];
  return {
    kind: "preset",
    backend: model.backend,
    model: model.model,
    voice: voice.id,
  };
}
