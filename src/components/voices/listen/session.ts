import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  type ListenAction_Deserialize,
  type ListenClip_Serialize,
  type ListenSnapshot_Serialize,
} from "@/lib/bindings";
import { processing } from "./status";

export type Snapshot = ListenSnapshot_Serialize;
export type Clip = ListenClip_Serialize;
export type Action = Extract<
  ListenAction_Deserialize,
  {
    kind:
      | "start"
      | "manual"
      | "stop"
      | "finish"
      | "discard"
      | "delete"
      | "resize"
      | "cancel"
      | "retry";
  }
>;
export type Control = (action: Action) => Promise<Snapshot | null>;

export function target(clip: Clip) {
  return { clip: clip.id, revision: clip.revision };
}

export function useListenSession() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const [offline, setOffline] = useState(false);
  const [fault, setFault] = useState<{ code: string; source?: string }>();
  const latest = useRef<Snapshot | null>(null);
  const receive = useCallback((next: Snapshot | null) => {
    const prior = latest.current;
    if (
      prior &&
      next &&
      (prior.ticket !== next.ticket || prior.sequence >= next.sequence)
    )
      return;
    latest.current = next;
    setSnapshot(next);
  }, []);
  // Keep the host lease alive while idle. Refresh faster while metering or processing.
  const interval =
    snapshot?.capture || snapshot?.clips.some(processing) ? 200 : 1000;
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    async function poll() {
      if (polling) return;
      polling = true;
      clearTimeout(timer);
      try {
        const next = await commands.listenSnapshot();
        if (!live) return;
        receive(next);
        setOffline(false);
      } catch {
        if (live) setOffline(true);
      } finally {
        polling = false;
        if (live) timer = setTimeout(poll, interval);
      }
    }
    void poll();
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [receive, interval]);
  const control = useCallback<Control>(
    async (action) => {
      const current = latest.current;
      if (current?.owner !== "listen") return null;
      try {
        const next = await commands.listenControl(current.ticket, action);
        receive(next);
        if (action.kind !== "resize") setFault(undefined);
        return next;
      } catch (error) {
        setFault({
          code: typeof error === "string" ? error : "listen_invalid",
          source: action.kind === "start" ? action.source : undefined,
        });
        return null;
      }
    },
    [receive],
  );
  return { snapshot, offline, control, fault };
}

// Ignore stale device and resource responses after a refresh or ticket change.
export function useListenRead<T>(
  read: () => Promise<T>,
  pollWhile?: (value: T) => boolean,
) {
  const reload = useRef<() => void>(() => {});
  const [result, setResult] = useState<{
    read: typeof read;
    data?: T;
    error?: string;
  }>();
  const refresh = useCallback(() => reload.current(), []);
  useEffect(() => {
    let revision = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      clearTimeout(timer);
      const request = ++revision;
      try {
        const data = await read();
        if (request !== revision) return;
        setResult({ read, data });
        if (pollWhile?.(data)) timer = setTimeout(load, 1200);
      } catch (error) {
        if (request === revision)
          setResult({
            read,
            error: typeof error === "string" ? error : "listen_invalid",
          });
      }
    }
    reload.current = load;
    void load();
    return () => {
      revision++;
      reload.current = () => {};
      clearTimeout(timer);
    };
  }, [read, pollWhile]);
  return {
    data: result?.read === read ? result.data : undefined,
    error: result?.read === read ? result.error : undefined,
    refresh,
  };
}
