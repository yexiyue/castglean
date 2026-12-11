import { useCallback, useEffect, useRef, useState } from "react";
import {
  commands,
  events,
  type QueuedMessage_Deserialize as QueuedMessage,
  type QueueEdit_Deserialize as QueueEdit,
  type MessageQueue_Serialize as MessageQueue,
} from "@/lib/bindings";

import { useWorkspaceState } from "@/lib/desktop-session";
import type { AgentStart } from "@/lib/ai";

export type QueueAdd = { item: QueuedMessage; draftKey: string };
type PendingAdd = QueueAdd & { revision: number };

async function runAccepted(session: string, item: QueuedMessage) {
  const { id, text, ...binding } = item;
  const request: AgentStart = {
    ...binding,
    input: {
      protocolVersion: "1.0",
      threadId: session,
      runId: id,
      state: {},
      messages: [{ id, role: "user", content: text }],
      tools: [],
      context: [],
      forwardedProps: {},
    },
  };
  try {
    return (await commands.agentRequestStatus(request)) !== null;
  } catch (error) {
    // The host found this session/request ID with a different request hash.
    // A queued item may have been edited or rebound before it started.
    if (error === "conflict") return true;
    throw error;
  }
}

/** Events invalidate the cached queue. The host remains its only writer. */
export function useMessageQueue(projectId: string, session: string | null) {
  const [pendingAdd, setPendingAdd] = useWorkspaceState<PendingAdd | null>(
    projectId,
    `agentQueueAdd:${session}`,
    null,
  );
  const [snapshot, setSnapshot] = useState<{
    session: string;
    queue: MessageQueue;
  } | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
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
      const next = await commands.agentQueueEdit(session, expected, change);
      accept(session, next);
      return next;
    } catch (error) {
      await reload();
      throw error;
    }
  }
  async function add(attempt: QueueAdd) {
    if (!session || !queue) throw new Error("queue_unavailable");
    const { item } = attempt;
    const revision = pendingAdd?.revision ?? queue.revision;
    const resolve = () =>
      setPendingAdd((current) =>
        current?.item.id === item.id ? null : current,
      );

    if (pendingAdd) {
      const fresh = await commands.agentQueue(session);
      accept(session, fresh);
      if (
        fresh.items.some((queued) => queued.id === item.id) ||
        fresh.lastStarted === item.id ||
        (await runAccepted(session, item))
      ) {
        resolve();
        return;
      }
      // An intervening writer may have removed the item. Replaying the old
      // revision is harmless. Applying it to a new revision could undo removal.
      if (fresh.revision !== revision) {
        resolve();
        throw "conflict";
      }
    } else {
      setPendingAdd({ ...attempt, revision });
    }

    try {
      await edit({ type: "add", item }, revision);
    } catch (error) {
      // A retry from a remounted composer may have won the same revision.
      // Reconcile a conflict by ID before releasing the original identity.
      if (error === "invalid_request") resolve();
      throw error;
    }
    resolve();
  }
  return {
    queue,
    add,
    pendingAdd,
    edit,
    reload,
    unavailable: !!session && unavailable === session,
  };
}
