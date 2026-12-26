import { useLingui } from "@lingui/react/macro";
import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo, useState } from "react";
import {
  type ChapterAudioDeviceChoice,
  commands,
  type Language,
  type Recommendation_Serialize as Recommendation,
} from "@/lib/bindings";
import { displayModel } from "@/lib/models";
import { sharedSpeechRead, useSpeechCatalog } from "./use-speech-catalog";

type Context = [
  string | null,
  string | null,
  ChapterAudioDeviceChoice | null,
  Language | null,
];

const read = sharedSpeechRead((context: Context) =>
  commands.ttsRecommend(...context),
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
  const { i18n } = useLingui();
  const result =
    enabled && settled?.key === key && settled.attempt === attempt
      ? settled
      : null;
  const current = result?.recommendation;
  const recommendation = useMemo(
    () =>
      current
        ? {
            ...current,
            primary: displayModel(current.primary, i18n),
            lighter: displayModel(current.lighter, i18n),
          }
        : null,
    [current, i18n],
  );
  return {
    recommendation,
    pending: enabled && isTauri() && !error && !result,
    failed: !!error || result?.failed === true,
    retry,
  };
}
