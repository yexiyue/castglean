import { useEffect, useRef, useState } from "react";

// One request at a time. Switching views aborts the previous generation.
export function useSupportPoll(
  load: (signal: AbortSignal) => Promise<void>,
  interval: number | null,
) {
  const [failed, setFailed] = useState(false);
  const retry = useRef<() => void>(undefined);
  useEffect(() => {
    setFailed(false);
    if (!interval) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    let busy = false;
    const period = interval;
    let delay = period;
    async function poll() {
      if (busy || signal.aborted || document.hidden) return;
      busy = true;
      window.clearTimeout(timer);
      try {
        await load(signal);
        if (!signal.aborted) setFailed(false);
        delay = period;
      } catch {
        if (!signal.aborted) setFailed(true);
        delay = Math.min(120000, delay * 2);
      } finally {
        busy = false;
        if (!signal.aborted) timer = window.setTimeout(poll, delay);
      }
    }
    retry.current = poll;
    void poll();
    window.addEventListener("focus", poll);
    window.addEventListener("online", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      retry.current = undefined;
      controller.abort();
      window.clearTimeout(timer);
      window.removeEventListener("focus", poll);
      window.removeEventListener("online", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [interval, load]);
  return { failed, refresh: () => retry.current?.() };
}
