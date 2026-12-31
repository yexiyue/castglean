import { useCallback, useEffect, useRef, useState } from "react";

// Host-confirmed preferences. A failed write leaves the previous value visible.
export function useSpeechPreference<T extends string>(
  command: (value: T | null) => Promise<T>,
) {
  const [preference, setPreference] = useState<T | null>(null);
  const revision = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<"read" | "save" | null>(null);
  const read = useCallback(async () => {
    const token = ++revision.current;
    setError(null);
    try {
      const value = await command(null);
      if (token === revision.current) setPreference(value);
    } catch {
      if (token === revision.current) setError("read");
    }
  }, [command]);

  useEffect(() => {
    void read();
    return () => {
      revision.current++;
    };
  }, [read]);

  async function save(next: T) {
    if (!preference || next === preference || saving) return;
    setSaving(true);
    setError(null);
    try {
      setPreference(await command(next));
    } catch {
      setError("save");
    } finally {
      setSaving(false);
    }
  }

  return { preference, saving, error, read, save };
}
