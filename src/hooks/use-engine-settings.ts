import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { EngineSettingsView } from "@/lib/bindings";
import { commands } from "@/lib/bindings";

/** 把宿主返回的错误转成可展示的文本。 */
export function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (
    cause !== null &&
    typeof cause === "object" &&
    "Invalid" in cause &&
    typeof cause.Invalid === "string"
  ) {
    return cause.Invalid;
  }
  return String(cause);
}

export type EngineSettingsState = {
  /** 宿主保存的引擎设置；读取完成前为 null。 */
  settings: EngineSettingsView | null;
  /** 读取失败的原因；宿主不可用时说明原因，不假装有默认值。 */
  error: string | null;
  setSettings: (next: EngineSettingsView) => void;
};

/**
 * 读取宿主保存的引擎设置：本地目录与下载源。
 * 设置页在重新打开时刷新，编辑期间保持草稿基于的修订。
 */
export function useEngineSettings(
  enabled = true,
  clear = false,
): EngineSettingsState {
  const [settings, setSettings] = useState<EngineSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    // A hidden clean settings page must not probe a stale strategy on the next visit.
    if (clear) {
      setSettings(null);
      setError(null);
      return;
    }
    if (!enabled || !isTauri()) return;
    let active = true;
    void commands
      .getEngineSettings()
      .then((current) => {
        if (!active) return;
        setSettings(current);
        setError(null);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [enabled, clear]);
  return { settings, error, setSettings };
}
