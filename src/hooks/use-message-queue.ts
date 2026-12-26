import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type MessageQueue_Serialize as MessageQueue,
  type QueueEdit_Deserialize as QueueEdit,
} from "@/lib/bindings";

/** Events invalidate the cached queue. The host remains its only writer. */
export function useMessageQueue(session: string | null) {
  const [snapshot, setSnapshot] = useState<{
    session: string;
    queue: MessageQueue;
  } | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  // The composer remounts on session switches. Keep unconfirmed IDs with the queue.
  const pendingAdds = useRef(new Map<string, { key: string; id: string }>());
  const current = useRef(session);
  current.current = session;
  const accept = useCallback((id: string, queue: MessageQueue) => {
    if (current.current !== id) return;
    setUnavailable(null);
    setSnapshot((old) =>
      old?.session === id && old.queue.revision > queue.revision
        ? old
        : { session: id, queue },
    );
  }, []);
  const reload = useCallback(async () => {
    if (!session) return;
    try {
      accept(session, await commands.agentQueue(session));
    } catch {
      if (current.current === session) setUnavailable(session);
    }
  }, [session, accept]);
  useEffect(() => {
    if (!session) return;
    let live = true;
    const read = () => {
      if (live) void reload();
    };
    const listener = events.messageQueueChanged.listen(({ payload }) => {
      if (payload.session === session) read();
    });
    void listener.then(read, read);
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
      void listener.then(
        (stop) => stop(),
        () => {},
      );
    };
  }, [session, reload]);
  const queue =
    session && snapshot?.session === session ? snapshot.queue : null;
  async function edit(change: QueueEdit, expected = queue?.revision) {
    if (!session || expected === undefined)
      throw new Error("queue_unavailable");
    try {
      accept(session, await commands.agentQueueEdit(session, expected, change));
    } catch (error) {
      await reload();
      throw error;
    }
  }
  return {
    queue,
    pendingAdds,
    edit,
    reload,
    unavailable: !!session && unavailable === session,
  };
}
