import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type PreflightReport } from "@/lib/bindings";
import { desktop } from "@/lib/local-projects";

// Settings stays mounted while hidden. Ignore results from earlier visits and retries.
export function useSetupPreflight(enabled = true) {
  const [report, setReport] = useState<PreflightReport | null>(null);
  const [loading, setLoading] = useState(desktop && enabled);
  const [failed, setFailed] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!desktop || !enabled) return;
    const request = ++generation.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await commands.setupPreflight();
      if (generation.current === request) setReport(result);
    } catch {
      if (generation.current === request) {
        setReport(null);
        setFailed(true);
      }
    } finally {
      if (generation.current === request) setLoading(false);
    }
  }, [enabled]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);
  return { report, loading, failed, refresh };
}
