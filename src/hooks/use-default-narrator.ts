import type { ChapterAudioDeviceChoice } from "@/lib/bindings";
import { defaultNarrator } from "@/lib/narrator-choice";
import { useModelResources } from "./use-model-resources";

export function useDefaultNarrator(
  enabled: boolean,
  device: ChapterAudioDeviceChoice | null,
) {
  const { entries } = useModelResources();
  return enabled ? defaultNarrator(entries, device) : null;
}
