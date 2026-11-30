import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  events,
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
      if (change !== null) setSaving(true);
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
    setSaving(false);
    if (!enabled) return;
    let active = true;
    const subscription = events.bookAudioChanged.listen(({ payload }) => {
      if (active && (payload === null || payload === projectId)) request(null);
    });
    // Subscribe before reading so a host write during mount is seen by either path.
    void subscription.then(
      () => {
        if (active) request(null);
      },
      () => {
        if (active) request(null);
      },
    );
    return () => {
      active = false;
      version.current++;
      void subscription.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [enabled, projectId, request]);

  return { snapshot, failed, saving, request };
}
