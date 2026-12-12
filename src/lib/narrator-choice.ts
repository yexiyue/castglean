import type { ChapterAudioDeviceChoice, ModelEntry } from "./bindings";

export function supportsNarration(
  entry: ModelEntry,
  device: ChapterAudioDeviceChoice | null,
) {
  if (!entry.capabilities.preset) return false;
  if (!device) return entry.available_devices.length > 0;
  return entry.available_devices.includes(device === "metal" ? "Metal" : "Cpu");
}
