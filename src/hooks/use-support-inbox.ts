import { useCallback, useEffect, useRef, useState } from "react";
import { createSupportClient, type SupportClient } from "@/lib/support/client";
import type { Message, Ticket } from "@/lib/support/model";
import {
  forgetSession,
  readSession,
  startSession,
  watchSession,
} from "@/lib/support/session";
import { useSupportPoll } from "./use-support-poll";

type View = "inbox" | "new" | "forget" | { id: string; sent?: Message[] };
type Client = SupportClient | "unavailable" | null;

function restore(project: string): Client {
  try {
    const session = readSession(project);
    return session ? createSupportClient(project, session) : null;
  } catch {
    return "unavailable";
  }
}

export function useSupportInbox(project: string | null) {
  const [client, setClient] = useState<Client>(null);
  const [tickets, setTickets] = useState<Ticket[]>();
  const [view, setView] = useState<View | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<"storage" | "send">();
  const [sending, setSending] = useState(false);
  const pending = useRef<AbortController | null>(null);

  const reset = useCallback((next: Client) => {
    pending.current?.abort();
    pending.current = null;
    setSending(false);
    setClient(next);
    setTickets(undefined);
    setDrafts({});
    setError(undefined);
    setView(null);
  }, []);

  useEffect(() => {
    if (!project) {
      reset(null);
      return;
    }
    const sync = () => reset(restore(project));
    sync();
    const unsubscribe = watchSession(project, sync);
    return () => {
      pending.current?.abort();
      unsubscribe();
    };
  }, [project, reset]);

  const connected = client === "unavailable" ? null : client;
  const thread = typeof view === "object" ? view : null;
  const key = thread?.id ?? "new";
  const text = drafts[key] ?? "";
  const active = project && connected && !sending && !thread;
  const interval = view ? 15_000 : 60_000;
  const loadTickets = useCallback(
    async (signal: AbortSignal) => {
      if (!connected) return;
      const list = await connected.tickets(signal);
      if (!signal.aborted) setTickets(list);
    },
    [connected],
  );
  const poll = useSupportPoll(loadTickets, active ? interval : null);

  const acknowledge = useCallback((id: string) => {
    setTickets((list) =>
      list?.map((item) => (item.id === id ? { ...item, unread: false } : item)),
    );
  }, []);

  const navigate = useCallback((next: View | null) => {
    if (pending.current) return;
    setError(undefined);
    setView(next);
  }, []);
  const open = useCallback(
    () => navigate(client ? "inbox" : "new"),
    [client, navigate],
  );

  function forget() {
    if (!project) return;
    try {
      forgetSession(project);
      reset(null);
    } catch {
      setError("storage");
    }
  }

  async function send() {
    if (!project || pending.current || !text.trim() || client === "unavailable")
      return;
    let api = client;
    if (!api) {
      try {
        api = createSupportClient(project, startSession(project));
        setClient(api);
      } catch {
        setError("storage");
        return;
      }
    }
    const controller = new AbortController();
    pending.current = controller;
    setSending(true);
    setError(undefined);
    try {
      const receipt = await api.send(
        thread?.id ?? null,
        text,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDrafts((current) => ({ ...current, [key]: "" }));
      setView({
        id: receipt.ticketId,
        sent: [...(thread?.sent ?? []), receipt.sent],
      });
    } catch {
      if (!controller.signal.aborted) setError("send");
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSending(false);
      }
    }
  }

  return {
    screen: typeof view === "string" ? view : thread && ("thread" as const),
    thread,
    open,
    navigate,
    acknowledge,
    tickets,
    poll,
    send,
    sending,
    forget,
    text,
    storageUnavailable: client === "unavailable",
    connected,
    error,
    setText(value: string) {
      setError(undefined);
      setDrafts((current) => ({ ...current, [key]: value }));
    },
  };
}
export type SupportInbox = ReturnType<typeof useSupportInbox>;
