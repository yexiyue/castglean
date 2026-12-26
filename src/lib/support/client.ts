import { z } from "zod";
import { US_INGEST } from "@/lib/posthog-config";
import { type Message, messageLimit, type Ticket } from "./model";
import type { SupportSession } from "./session";

const timestamp = z.iso.datetime({ offset: true });
// PostHog ticket IDs follow GUID syntax without RFC UUID version bits.
const ticketId = z.guid();
const ticket = z
  .object({
    id: ticketId,
    status: z.string(),
    last_message: z.string().nullish(),
    last_message_at: timestamp.nullish(),
    created_at: timestamp,
    unread_count: z.number(),
  })
  .transform(
    (row): Ticket => ({
      id: row.id,
      preview: row.last_message ?? "",
      updatedAt: row.last_message_at ?? row.created_at,
      resolved: row.status === "resolved",
      unread: row.unread_count > 0,
    }),
  );
function messageAuthor(type: string): Message["author"] {
  if (type === "customer") return "me";
  if (type === "AI") return "automated";
  return "team";
}
const message = z.object({
  id: z.string().min(1),
  author_type: z.string(),
  content: z.string(),
  created_at: timestamp,
  is_private: z.boolean().optional(),
});
const inboxPage = z.object({ results: z.array(ticket), count: z.number() });
const threadPage = z.object({
  ticket_id: ticketId,
  messages: z.array(message),
  has_more: z.boolean(),
  unread_count: z.number(),
});
const receipt = z.object({
  ticket_id: ticketId,
  message_id: z.string().min(1),
  created_at: timestamp,
});
const remoteConfig = z.object({
  conversations: z.object({
    enabled: z.literal(true),
    token: z.string().min(1),
    requireEmail: z.literal(false).optional(),
  }),
});

async function json(
  url: string,
  signal: AbortSignal,
  init?: RequestInit,
): Promise<unknown> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
  });
  if (!response.ok) throw new Error("Support unavailable");
  return response.json();
}

// Public PostHog widget protocol. The regular analytics SDK would also attach
// the project URL, analytics identity and session context.
export function createSupportClient(project: string, session: SupportSession) {
  let token: string | undefined;
  async function request(
    path: string,
    signal: AbortSignal,
    data?: Record<string, unknown>,
  ) {
    if (!token) {
      const config = await json(
        `https://us-assets.i.posthog.com/array/${encodeURIComponent(project)}/config`,
        signal,
      );
      token = remoteConfig.parse(config).conversations.token;
    }
    const url = new URL(`${US_INGEST}/api/conversations/v1/widget/${path}`);
    const headers = new Headers({ "X-Conversations-Token": token });
    if (!data) url.searchParams.set("widget_session_id", session.widget);
    else headers.set("Content-Type", "application/json");
    try {
      return await json(url.href, signal, {
        method: data ? "POST" : "GET",
        headers,
        body: data
          ? JSON.stringify({ ...data, widget_session_id: session.widget })
          : undefined,
      });
    } catch (error) {
      if (!signal.aborted) token = undefined;
      throw error;
    }
  }

  return {
    async tickets(signal: AbortSignal) {
      const items: Ticket[] = [];
      while (true) {
        const page = inboxPage.parse(
          await request(`tickets?limit=20&offset=${items.length}`, signal),
        );
        items.push(...page.results);
        if (!page.results.length || items.length >= page.count)
          return [...new Map(items.map((item) => [item.id, item])).values()];
      }
    },
    async messages(id: string, signal: AbortSignal, after?: string) {
      const items: Message[] = [];
      while (true) {
        const query = new URLSearchParams({ limit: "50" });
        if (after) query.set("after", after);
        const page = threadPage.parse(
          await request(`messages/${ticketId.parse(id)}?${query}`, signal),
        );
        if (page.ticket_id !== id) throw new Error("Unexpected ticket");
        for (const row of page.messages) {
          if (!row.is_private)
            items.push({
              id: row.id,
              author: messageAuthor(row.author_type),
              text: row.content,
              createdAt: row.created_at,
            });
        }
        const next = page.messages.at(-1)?.created_at;
        if (!page.has_more || !next)
          return {
            items,
            unread: page.unread_count > 0,
            cursor: next ?? after,
          };
        if (next === after) throw new Error("Invalid cursor");
        after = next;
      }
    },
    async send(id: string | null, text: string, signal: AbortSignal) {
      const content = text.trim();
      if (!content || text.length > messageLimit)
        throw new Error("Invalid message");
      const result = receipt.parse(
        await request("message", signal, {
          message: content,
          ticket_id: ticketId.nullable().parse(id),
          distinct_id: session.contact,
          traits: { name: null, email: null },
        }),
      );
      if (id && result.ticket_id !== id) throw new Error("Unexpected ticket");
      const sent: Message = {
        id: result.message_id,
        author: "me",
        text: content,
        createdAt: result.created_at,
      };
      return { ticketId: result.ticket_id, sent };
    },
    async read(id: string, signal: AbortSignal) {
      const result = await request(
        `messages/${ticketId.parse(id)}/read`,
        signal,
        {},
      );
      return z
        .object({ success: z.literal(true), unread_count: z.number() })
        .parse(result).unread_count;
    },
  };
}

export type SupportClient = ReturnType<typeof createSupportClient>;
