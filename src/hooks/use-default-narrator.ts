import type { ChapterAudioDeviceChoice } from "@/lib/bindings";
import { useTtsRecommendation } from "./use-tts-recommendation";

export function useDefaultNarrator(
  enabled: boolean,
  device: ChapterAudioDeviceChoice | null,
  projectId: string,
  chapterId: string,
) {
  const { recommendation } = useTtsRecommendation(
    enabled,
    projectId,
    chapterId,
    device,
  );
  return recommendation?.readyVoice ?? null;
}
