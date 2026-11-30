import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  type BookAudioChange,
  type BookAudioSettings_Serialize,
} from "@/lib/bindings";

// Finish earlier writes before a remounted workspace reads its defaults.
let pending = Promise.resolve();

export function useBookAudioSettings(projectId: string, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<BookAudioSettings_Serialize | null>(
    null,
  );
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const request = useCallback(
    (change: BookAudioChange | null) => {
      if (!enabled) return;
      setSaving(change !== null);
      const sequence = ++version.current;
      const result = pending.then(() =>
        commands.bookAudioSettings(projectId, change),
      );
      pending = result.then(
        (next) => {
          if (sequence === version.current) {
            setSaving(false);
            setSnapshot(next);
            setFailed(false);
          }
        },
        () => {
          if (sequence === version.current) {
            setSaving(false);
            setFailed(true);
          }
        },
      );
    },
    [enabled, projectId],
  );
  useEffect(() => {
    setSnapshot(null);
    setFailed(false);
    request(null);
    return () => {
      version.current++;
    };
  }, [request]);

  return { snapshot, failed, saving, request };
}
