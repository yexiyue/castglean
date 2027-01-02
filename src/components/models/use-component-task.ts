import { useEffect, useEffectEvent, useState } from "react";
import {
  type Accelerator,
  type ComponentProgress,
  commands,
} from "@/lib/bindings";
import { useComponentCache } from "./component-cache";

// A task outlives the settings panel. Reattach to an in-flight host operation on mount.
export function useComponentTask(
  refresh: () => Promise<void>,
  onChanging: (changing: boolean) => void,
) {
  const cache = useComponentCache();
  const [progress, setProgress] = useState<ComponentProgress | null>(null);
  const [active, setActive] = useState<Accelerator | null>(null);
  const [confirm, setConfirm] = useState<Accelerator | null>(null);
  const [error, setError] = useState<{
    kind: Accelerator;
    reason: string;
    retry?: boolean;
  }>();
  const current = active ?? progress?.kind;
  const blocked = !!current || cache.clearing;
  const changing = !!current;
  useEffect(() => {
    onChanging(changing);
    return () => onChanging(false);
  }, [changing, onChanging]);
  const onFinished = useEffectEvent(async () => {
    await Promise.all([refresh(), cache.read()]);
  });
  useEffect(() => {
    let observed = false;
    let alive = true;
    let timer: number;
    const read = async () => {
      try {
        const next = await commands.componentProgress(null, false);
        if (!alive) return;
        if (!next && observed && !active) await onFinished();
        if (!alive) return;
        observed = !!next;
        if (next || !active) setProgress(next);
        if (next || active) timer = window.setTimeout(read, 600);
      } catch {
        if (alive && (observed || active))
          timer = window.setTimeout(read, 1500);
      }
    };
    void read();
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [active]);
  const change = async (kind: Accelerator, remove: boolean) => {
    setActive(kind);
    if (remove)
      setProgress({
        kind,
        phase: { kind: "removing" },
        cancellable: false,
        bytes_per_second: null,
      });
    setConfirm(null);
    setError(undefined);
    try {
      await commands.manageComponent(kind, remove);
      await refresh();
    } catch (reason) {
      setError({ kind, reason: String(reason), retry: !remove });
    } finally {
      await cache.read();
      setProgress(null);
      setActive(null);
    }
  };
  const stop = async (kind: Accelerator, pause: boolean) => {
    try {
      const next = await commands.componentProgress(kind, pause);
      setProgress((old) => (old?.kind === kind ? next : old));
    } catch {
      setError({ kind, reason: "busy" });
    }
  };
  const clear = (kind: Accelerator) => {
    setError(undefined);
    void cache.read(kind);
  };
  return {
    cache,
    progress,
    confirm,
    setConfirm,
    error,
    current,
    blocked,
    change,
    stop,
    clear,
  };
}
