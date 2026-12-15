import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands, events, type StyleAnalysisMode } from "@/lib/bindings";

export function useStyleAnalysisMode(enabled = true) {
  const desktop = enabled && isTauri();
  const [mode, setConfirmed] = useState<StyleAnalysisMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"read" | "save" | null>(null);
  const revision = useRef(0);

  const confirm = useCallback((value: StyleAnalysisMode) => {
    revision.current++;
    setConfirmed(value);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    if (!desktop) return;
    const token = ++revision.current;
    setError(null);
    try {
      const value = await commands.styleAnalysisMode(null);
      if (revision.current === token) confirm(value);
    } catch {
      if (revision.current === token) setError("read");
    }
  }, [desktop, confirm]);

  useEffect(() => {
    if (!desktop) {
      setConfirmed(null);
      setError(null);
      return;
    }
    let active = true;
    const unlisten = events.styleAnalysisModeChanged.listen(({ payload }) => {
      if (active) confirm(payload);
    });
    void refresh();
    return () => {
      active = false;
      revision.current++;
      void unlisten.then((stop) => stop()).catch(() => {});
    };
  }, [desktop, confirm, refresh]);

  async function setMode(next: StyleAnalysisMode): Promise<void> {
    if (!desktop || saving || !mode || next === mode) return;
    const token = ++revision.current;
    setSaving(true);
    setError(null);
    try {
      const saved = await commands.styleAnalysisMode(next);
      // The host may already have published this save or a newer change.
      if (revision.current === token) confirm(saved);
    } catch {
      if (revision.current === token) setError("save");
    } finally {
      setSaving(false);
    }
  }

  return { mode, saving, error, setMode, refresh };
}
