import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
  type ChapterAudioDeviceChoice,
  commands,
  type Language,
  type Recommendation_Serialize as Recommendation,
  type RecommendedModel_Serialize as RecommendedModel,
} from "@/lib/bindings";
import { sharedSpeechRead, useSpeechCatalog } from "./use-speech-catalog";

type Context = [
  string | null,
  string | null,
  ChapterAudioDeviceChoice | null,
  Language | null,
];

function displayModel(model: RecommendedModel | null): RecommendedModel | null {
  if (model?.backend !== "kokoro") return model;
  // The registry title predates Metal/CUDA. The recommendation shows the actual device separately.
  return { ...model, name: model.name.replace(/ \(Candle\/ORT CPU\)$/, "") };
}

const read = sharedSpeechRead(
  async (context: Context): Promise<Recommendation> => {
    const recommendation = await commands.ttsRecommend(...context);
    return {
      ...recommendation,
      primary: displayModel(recommendation.primary),
      lighter: displayModel(recommendation.lighter),
    };
  },
);

export function useTtsRecommendation(
  enabled: boolean,
  projectId: string | null,
  chapterId: string | null,
  device: ChapterAudioDeviceChoice | null,
  language: Language | null = null,
) {
  const { loading, error, catalogKey, attempt, retry } =
    useSpeechCatalog(enabled);
  const key = JSON.stringify([
    projectId,
    chapterId,
    device,
    language,
    catalogKey,
  ]);
  const [settled, setSettled] = useState<{
    key: string;
    attempt: number;
    recommendation: Recommendation | null;
    failed: boolean;
  }>();
  useEffect(() => {
    if (!enabled || !isTauri() || loading || error) return;
    let current = true;
    void read(JSON.stringify([key, attempt]), [
      projectId,
      chapterId,
      device,
      language,
    ]).then(
      (recommendation) => {
        if (current)
          setSettled({ key, attempt, recommendation, failed: false });
      },
      () => {
        if (current)
          setSettled({ key, attempt, recommendation: null, failed: true });
      },
    );
    return () => {
      current = false;
    };
  }, [
    attempt,
    chapterId,
    device,
    enabled,
    error,
    key,
    language,
    loading,
    projectId,
  ]);
  const result =
    enabled && settled?.key === key && settled.attempt === attempt
      ? settled
      : null;
  return {
    recommendation: result?.recommendation ?? null,
    pending: enabled && isTauri() && !error && !result,
    failed: !!error || result?.failed === true,
    retry,
  };
}
