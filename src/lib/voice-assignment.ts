import type {
  ChapterAudioDeviceChoice,
  LibraryVoice,
  ManualBindingEdit,
  ModelEntry,
  VoiceRef,
} from "./bindings";
import { modelId } from "./models";
import { supportsReference } from "./reference-duration";

export function bindingEdit(
  voice: VoiceRef | null,
  clone?: ModelEntry,
): ManualBindingEdit {
  if (!voice) return { type: "unbind" };
  if (voice.kind === "library" && clone)
    return {
      type: "bind_clone",
      voice,
      backend: clone.backend,
      model: clone.model,
    };
  return { type: "bind", voice };
}

export function auditionDevice(
  entry: ModelEntry,
  device?: ChapterAudioDeviceChoice | null,
) {
  if (!device)
    return entry.available_devices.find(
      (d) =>
        d === "Cuda" ||
        d === "Vulkan" ||
        d === "Rocm" ||
        d === "Metal" ||
        d === "Cpu",
    );
  const requested = device === "metal" ? "Metal" : "Cpu";
  return entry.available_devices.includes(requested) ? requested : undefined;
}

/** Manual choices use recording constraints. The official matrix guides automatic casting only. */
export function compatibleReference(asset: LibraryVoice, entry: ModelEntry) {
  if (!asset.transcript.trim()) return false;
  return asset.duration == null || supportsReference(entry, asset.duration);
}

export type CloneModelOption = {
  id: string;
  entry: ModelEntry;
  status: "unsupported" | "missing" | "ready";
};

/** A draft or saved model stays selected even when it needs repair. */
export function cloneModelOptions(
  ordered: ModelEntry[],
  asset: LibraryVoice | undefined,
  device: ChapterAudioDeviceChoice | null | undefined,
  selected: string | null,
  hint?: string | null,
) {
  const choices: CloneModelOption[] = [];
  if (asset) {
    for (const entry of ordered) {
      if (
        !entry.capabilities.reference_cloning ||
        !compatibleReference(asset, entry)
      )
        continue;
      let status: CloneModelOption["status"] = "ready";
      if (!auditionDevice(entry, device)) status = "unsupported";
      else if (entry.resource !== "Ready") status = "missing";
      choices.push({ id: modelId(entry), entry, status });
    }
  }

  const ready = choices.filter((option) => option.status === "ready");
  const recommended = ready.find((option) => option.id === hint) ?? ready[0];
  const active =
    selected ??
    recommended?.id ??
    choices.find((option) => option.status === "missing")?.id;
  const current = choices.find((option) => option.id === active);
  return {
    choices,
    recommended,
    active,
    current,
    canApply: !asset || current?.status === "ready",
  };
}
