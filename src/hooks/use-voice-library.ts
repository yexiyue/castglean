import { isTauri } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands } from "@/lib/bindings";
import type { VoiceError, VoiceInventory } from "@/lib/voices";

export function useVoiceLibrary(revision: string) {
  const desktop = isTauri();
  const [inventory, setInventory] = useState<VoiceInventory>({
    voices: [],
    diagnostics: [],
  });
  const [error, setError] = useState<VoiceError | null>(null);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [loading, setLoading] = useState(desktop);
  const generation = useRef(0);
  const acceptInventory = useCallback((next: VoiceInventory) => {
    generation.current += 1;
    setInventory(next);
    setHasSnapshot(true);
    setError(null);
    setLoading(false);
  }, []);
  const refresh = useCallback(
    async (propagateError = false) => {
      if (!desktop) return;
      const current = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const next = await commands.listLibraryVoices();
        if (generation.current === current) {
          setInventory(next);
          setHasSnapshot(true);
        }
      } catch (cause) {
        if (generation.current === current) setError(cause as VoiceError);
        if (propagateError) throw cause;
      } finally {
        if (generation.current === current) setLoading(false);
      }
    },
    [desktop],
  );
  useEffect(() => {
    void revision;
    void refresh();
    return () => {
      generation.current += 1;
    };
  }, [revision, refresh]);
  return {
    ...inventory,
    hasSnapshot,
    error,
    loading,
    refresh,
    acceptInventory,
    desktop,
  };
}
