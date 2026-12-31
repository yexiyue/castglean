import { useCallback, useEffect, useRef, useState } from "react";
import { createSupportClient, type SupportClient } from "@/lib/support/client";
import { UploadError } from "@/lib/support/images";
import { appendSent, type Message, type Ticket } from "@/lib/support/model";
import {
  forgetSession,
  readSession,
  startSession,
  watchSession,
} from "@/lib/support/session";
import { useSupportPoll } from "./use-support-poll";

type View = "inbox" | "new" | "forget" | { id: string; sent?: Message[] };
type Draft = { text: string; images: File[] };
const emptyDraft: Draft = { text: "", images: [] };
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
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [error, setError] = useState<"storage" | "send" | "upload">();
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
  const { images, text } = drafts[key] ?? emptyDraft;
  function updateDraft(change: Partial<Draft>) {
    setError(undefined);
    setDrafts((current) => ({
      ...current,
      [key]: { ...(current[key] ?? emptyDraft), ...change },
    }));
  }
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

  async function runExclusive(
    failure: "storage" | "send",
    action: (signal: AbortSignal) => Promise<void>,
  ) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSending(true);
    setError(undefined);
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof UploadError ? "upload" : failure);
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setSending(false);
      }
    }
  }

  async function forget() {
    if (!project) return;
    await runExclusive("storage", async (signal) => {
      if (connected && !(await connected.clearImages()))
        throw new Error("Image cleanup failed");
      if (signal.aborted) return;
      // A different window may have replaced the session during cleanup.
      if (connected && !connected.ownsSession(readSession(project))) {
        reset(restore(project));
        return;
      }
      forgetSession(project);
      reset(null);
    });
  }

  async function send() {
    if (
      !project ||
      (!text.trim() && !images.length) ||
      client === "unavailable"
    )
      return;
    await runExclusive("send", async (signal) => {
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
      const receipt = await api.send(thread?.id ?? null, text, signal, images);
      if (signal.aborted) return;
      updateDraft(emptyDraft);
      setView({
        id: receipt.ticketId,
        sent: appendSent(thread?.sent ?? [], receipt.sent),
      });
    });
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
    images,
    setImages: (images: File[]) => updateDraft({ images }),
    setText: (text: string) => updateDraft({ text }),
  };
}
export type SupportInbox = ReturnType<typeof useSupportInbox>;
