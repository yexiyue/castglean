import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useSyncExternalStore } from "react";
import type { LlmSnapshot } from "@/lib/bindings";
import { commands } from "@/lib/bindings";

// The host owns connections. A delayed read must never replace a newer edit.
type ConnectionState = { snapshot: LlmSnapshot | null; failed: boolean };
const initial: ConnectionState = { snapshot: null, failed: false };
let current = initial;
let reading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function publish(next: ConnectionState) {
  current = next;
  for (const listener of listeners) listener();
}

export function publishLlmSnapshot(snapshot: LlmSnapshot) {
  publish({ snapshot, failed: false });
}

export function refreshLlmConnections() {
  if (reading) return reading;
  const previous = current;
  if (previous.failed) publish({ ...previous, failed: false });
  const start = current;
  reading = commands
    .llmSnapshot()
    .then(
      (next) => {
        if (start === current) publishLlmSnapshot(next);
      },
      (cause: unknown) => {
        if (start !== current) return;
        publish({ ...current, failed: true });
        throw cause;
      },
    )
    .finally(() => {
      reading = null;
    });
  return reading;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLlmConnections(enabled = true) {
  const state = useSyncExternalStore(subscribe, () => current);
  useEffect(() => {
    if (enabled && isTauri()) void refreshLlmConnections().catch(() => {});
  }, [enabled]);
  return enabled ? state : initial;
}
