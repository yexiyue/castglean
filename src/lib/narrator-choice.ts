import type { ModelEntry, VoiceRef } from "./bindings";

export function narratorModel(entries: ModelEntry[], readyOnly: boolean) {
  const models = entries.filter(
    (entry) =>
      entry.capabilities.preset &&
      entry.available_devices.includes("Cpu") &&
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

export function defaultNarrator(entries: ModelEntry[]): VoiceRef | null {
  const model = narratorModel(entries, true);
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
