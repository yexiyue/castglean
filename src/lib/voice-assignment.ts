import type {
  ChapterAudioDeviceChoice,
  ModelEntry,
  LibraryVoice,
  VoiceRef,
} from "./bindings";

export function bindingEdit(voice: VoiceRef | null, clone?: ModelEntry) {
  if (!voice) return { type: "unbind" } as const;
  if (voice.kind === "library" && clone)
    return {
      type: "bind_clone",
      voice,
      backend: clone.backend,
      model: clone.model,
    } as const;
  return { type: "bind", voice } as const;
}

export function auditionDevice(
  entry: ModelEntry,
  device?: ChapterAudioDeviceChoice | null,
) {
  return entry.available_devices.find((d) =>
    device
      ? d === (device === "metal" ? "Metal" : "Cpu")
      : d === "Metal" || d === "Cpu",
  );
}

/** Mirror host reference eligibility for immediate feedback. The host rechecks the asset on commit. */
export function compatibleReference(asset: LibraryVoice, entry: ModelEntry) {
  if (!asset.transcript.trim()) return false;
  // The official test matrix guides automatic casting only.
  const duration = asset.duration;
  return (
    duration == null ||
    (duration > 0 &&
      (entry.backend !== "qwen" || (duration >= 1 && duration <= 15)))
  );
}
