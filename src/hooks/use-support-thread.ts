import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SupportClient } from "@/lib/support/client";
import { type Message, mergeMessages } from "@/lib/support/model";
import { useSupportPoll } from "./use-support-poll";

export function useSupportThread(
  client: SupportClient,
  id: string,
  atEnd: boolean,
  acknowledge: (id: string) => void,
  sent?: Message[],
) {
  const cursor = useRef<string>(undefined);
  const lastRead = useRef<string>(undefined);
  const [messages, setMessages] = useState<Message[]>();
  const [unread, setUnread] = useState<string>();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const page = await client.messages(id, signal, cursor.current);
      if (signal.aborted) return;
      cursor.current = page.cursor;
      setMessages((current) =>
        current && !page.items.length
          ? current
          : [...(current ?? []), ...page.items],
      );
      setUnread(page.unread ? page.cursor : undefined);
    },
    [client, id],
  );
  const poll = useSupportPoll(load, 8_000);

  // Check visibility at the moment we acknowledge, including scroll events
  // that happen after the response. Refocusing also triggers a fresh poll.
  useEffect(() => {
    if (!unread || !atEnd || lastRead.current === unread) return;
    if (document.hidden || !document.hasFocus()) {
      setUnread(undefined);
      return;
    }
    const controller = new AbortController();
    void client
      .read(id, controller.signal)
      .then((remaining) => {
        if (controller.signal.aborted || remaining) return;
        lastRead.current = unread;
        acknowledge(id);
      })
      .catch(() => {
        // Retry on the next poll.
      })
      .finally(() => {
        if (!controller.signal.aborted) setUnread(undefined);
      });
    return () => controller.abort();
  }, [acknowledge, atEnd, client, id, unread]);

  const visible = useMemo(
    () =>
      messages || sent ? mergeMessages(sent ?? [], messages ?? []) : undefined,
    [messages, sent],
  );
  return { visible, ...poll };
}
