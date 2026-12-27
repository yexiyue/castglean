import { isTauri } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import {
  commands,
  events,
  type DesktopUpdateStatus_Serialize as Snapshot,
} from "./bindings";

const subscribers = new Set<() => void>();
function subscribe(listener: () => void) {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}
function notify() {
  for (const f of subscribers) f();
}
let state: Snapshot | null = null;
let issue: "read" | "action" | "tasks" | "bookmark" | null = null;
let retry: (() => void) | undefined;
export function updateIssue(error: typeof issue) {
  issue = error;
  notify();
}
export function useUpdateIssue() {
  return useSyncExternalStore(subscribe, () => issue);
}
export function useUpdate() {
  return useSyncExternalStore(subscribe, () => state);
}
export function useUpdatePhase() {
  return useSyncExternalStore(subscribe, () => state?.status);
}
export function retryUpdates() {
  retry?.();
}
export function watchUpdates() {
  if (!isTauri()) return;
  let generation = 0;
  let stop: (() => void) | undefined;
  async function connect() {
    const id = ++generation;
    stop?.();
    stop = undefined;
    let received = false;
    const receive = (next: Snapshot) => {
      if (id !== generation || (state && state.revision > next.revision))
        return;
      received = true;
      state = next;
      updateIssue(null);
    };
    try {
      const off = await events.desktopUpdateChanged.listen(({ payload }) =>
        receive(payload as Snapshot),
      );
      if (id !== generation) return off();
      stop = off;
      receive(await commands.desktopUpdateStatus());
    } catch {
      if (id === generation && !received) updateIssue("read");
    }
  }
  retry = () => void connect();
  retry();
  return () => {
    generation++;
    stop?.();
    retry = undefined;
  };
}
