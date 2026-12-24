import { Channel, isTauri } from "@tauri-apps/api/core";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { ModelResourceMessage, ModelResourceUpdate } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import {
  displayModel,
  type ModelEntry,
  modelCategory,
  modelId,
} from "@/lib/models";

export type ModelResources = {
  entries: ModelEntry[];
  /** Changes only when the host supplies a complete resource catalog. */
  catalogRevision: number;
  hasSnapshot: boolean;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
};
// One application-wide subscription. View unmounts must not restart integrity scans.
const listeners = new Set<() => void>();
type Inventory = Extract<ModelResourceMessage, { type: "inventory" }>;
let inventory: Inventory | null = null;
let state: ModelResources = {
  entries: [],
  catalogRevision: 0,
  hasSnapshot: false,
  loading: true,
  error: null,
  refresh,
};
let pending: Promise<void> | null = null;
let subscription: number | null = null;
let activeChannel: number | null = null;
let initialized = false;
let generation = 0;
function notify() {
  for (const listener of listeners) listener();
}
function publish(next: Partial<ModelResources>) {
  if (next.loading !== undefined) inventory = null;
  state = { ...state, ...next };
  notify();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Keep scan ticks separate from the catalog used for routing and casting. */
export function useModelInventory() {
  return useSyncExternalStore(subscribe, () => inventory);
}

function refresh(): Promise<void> {
  return pending ?? readResources(false);
}

/** A saved cache change supersedes even a scan that is still in flight. */
export function invalidateModelCache(): void {
  if (initialized) void readResources(true);
}

function readResources(cacheChanged: boolean): Promise<void> {
  if (!isTauri()) {
    publish({ loading: false });
    return Promise.resolve();
  }
  const current = ++generation;
  const previousSubscription = subscription;
  if (cacheChanged) {
    subscription = null;
    activeChannel = null;
  }
  publish({
    loading: true,
    error: null,
    ...(cacheChanged && { entries: [], hasSnapshot: false }),
  });
  pending = (async () => {
    if (cacheChanged && previousSubscription !== null) {
      await commands
        .unsubscribeModelResources(previousSubscription)
        .catch(() => {});
      if (current !== generation) return;
    }
    const latest = new Map<string, ModelResourceUpdate>();
    const channel = new Channel<ModelResourceMessage>();
    channel.onmessage = (message) => {
      if (message.type === "inventory") {
        if (current !== generation || !state.loading) return;
        inventory =
          message.total > 0 && message.checked < message.total ? message : null;
        notify();
        return;
      }
      if (message.type === "snapshot") {
        if (current !== generation) return;
        activeChannel = current;
        for (const update of message.updates)
          latest.set(modelId(update), update);
        publish({
          entries: message.entries.map((entry) => displayModel(entry)),
          catalogRevision: current,
          hasSnapshot: true,
          loading: false,
          error: null,
        });
        return;
      }
      if (current !== activeChannel) return;
      const update = message.update,
        key = modelId(update),
        previous = latest.get(key);
      if (
        previous &&
        (update.task_id < previous.task_id ||
          update.sequence <= previous.sequence)
      )
        return;
      latest.set(key, update);
      publish({
        entries: state.entries.map((entry) =>
          entry.backend === update.backend && entry.model === update.model
            ? { ...entry, resource: update.state }
            : entry,
        ),
      });
      // A new verified catalog may now be available; one shared refresh serves all views.
      if (update.state === "Ready")
        void Promise.resolve()
          .then(() => pending)
          .then(() => {
            if (current === activeChannel) return refresh();
          });
    };
    try {
      const id = await commands.subscribeModelResources(channel);
      if (current === generation) {
        const stale = subscription;
        subscription = id;
        if (stale !== null && stale !== id)
          void commands.unsubscribeModelResources(stale).catch(() => {});
      } else {
        await commands.unsubscribeModelResources(id).catch(() => {});
      }
    } catch {
      if (current === generation)
        publish({ loading: false, error: "resource_read_failed" });
    } finally {
      if (current === generation) pending = null;
    }
  })();
  return pending;
}
/** Voice pickers default to speech. All scopes share one host subscription. */
export function useModelResources(
  scope: "speech" | "analysis" | "all" = "speech",
): ModelResources {
  const snapshot = useSyncExternalStore(subscribe, () => state);
  useEffect(() => {
    if (!initialized) {
      initialized = true;
      void refresh();
    }
  }, []);
  return useMemo(() => {
    if (scope === "all") return snapshot;
    const entries = snapshot.entries.filter(
      (entry) => modelCategory(entry) === scope,
    );
    return { ...snapshot, entries };
  }, [scope, snapshot]);
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    generation += 1;
    activeChannel = null;
    listeners.clear();
    if (subscription !== null)
      void commands.unsubscribeModelResources(subscription).catch(() => {});
  });
}
