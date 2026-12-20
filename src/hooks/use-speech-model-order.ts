import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import {
  commands,
  type Language,
  type ModelEntry,
  type SpeechModelKey,
  type SpeechModelOrder_Serialize as SpeechModelOrder,
  type SpeechPreference,
} from "@/lib/bindings";
import { modelId } from "@/lib/models";
import { sharedSpeechRead, useSpeechCatalog } from "./use-speech-catalog";

const read = sharedSpeechRead(commands.speechModelOrder);

/** 手选沿用宿主顺序。读取失败时仍能浏览和搜索原目录。 */
export function useOrderedVoiceModels(models: ModelEntry[], enabled = true) {
  const { order, failed } = useSpeechModelOrder(
    enabled && models.length > 1,
    "unknown",
  );
  if (!enabled || failed || !order) return models;
  const positions = new Map(
    order.rows
      .filter((row) => row.automatic)
      .map((row, i) => [modelId(row), i]),
  );
  const rank = (entry: ModelEntry) =>
    positions.get(modelId(entry)) ?? positions.size;
  return [...models].sort((a, b) => rank(a) - rank(b));
}

type Settled = {
  key: string;
  language: Language;
  order: SpeechModelOrder | null;
  failed: boolean;
};

/**
 * 自动选择朗读模型的顺序视图。书籍语言、模型目录（就绪状态、可用设备）或本机
 * 偏好变化时重新读取；读取期间保留上一份结果并标为过期，列表不闪烁。
 */
export function useSpeechModelOrder(enabled: boolean, language: Language) {
  const { entries, loading, error, catalogKey, attempt, retry } =
    useSpeechCatalog(enabled);
  const key = JSON.stringify([language, catalogKey, attempt]);
  const [settled, setSettled] = useState<Settled>();
  useEffect(() => {
    if (!enabled || !isTauri() || loading || error) return;
    let current = true;
    void read(key, language).then(
      (order) => {
        if (current) setSettled({ key, language, order, failed: false });
      },
      () => {
        if (current)
          setSettled((previous) => ({
            key,
            language,
            order: previous?.language === language ? previous.order : null,
            failed: true,
          }));
      },
    );
    return () => {
      current = false;
    };
  }, [enabled, error, key, language, loading]);
  const fresh = enabled && !loading && !error && settled?.key === key;
  return {
    order: settled?.order ?? null,
    entries,
    /** 语言或目录刚变化、新结果尚未返回；此时沿用旧列表，但暂不允许调整。 */
    stale: !fresh || settled?.failed === true,
    pending: enabled && isTauri() && !error && !fresh,
    failed: !!error || (fresh && settled?.failed === true),
    retry,
    /** 传完整顺序保存，传空恢复自动排序；失败时抛出，由调用方回滚。 */
    save: async (
      order: SpeechModelKey[] | null,
      preference: SpeechPreference | null = null,
    ) => {
      const next = await commands.speechModelOrderSave(
        language,
        order,
        preference,
      );
      setSettled((previous) =>
        previous?.key === key
          ? { key, language, order: next, failed: false }
          : previous,
      );
      return next;
    },
  };
}
