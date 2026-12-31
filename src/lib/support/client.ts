import { z } from "zod";
import { US_INGEST } from "@/lib/posthog-config";
import { supportImageCache } from "./cache";
import {
  customerImageSlots,
  imageTypes,
  maxImageBytes,
  maxImages,
  replyPictures,
  UploadError,
} from "./images";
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
  content: z
    .string()
    .nullish()
    .transform((text) => text ?? ""),
  created_at: timestamp,
  is_private: z.boolean().optional(),
  rich_content: z.unknown().optional(),
  attachments: z.unknown().optional(),
});
const inboxPage = z.object({ results: z.array(ticket), count: z.number() });
const threadPage = z.object({
  ticket_id: ticketId,
  messages: z.array(message),
  has_more: z.boolean(),
  unread_count: z.number(),
});
const uploadReceipt = z.object({ id: z.guid() });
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
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(init?.body instanceof FormData ? 45000 : 12000),
    ]),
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
  const cache = supportImageCache(project, session);
  let token: string | undefined;
  async function request(
    path: string,
    signal: AbortSignal,
    data?: Record<string, unknown> | FormData,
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
    let body: FormData | string | undefined;
    if (!data) url.searchParams.set("widget_session_id", session.widget);
    else if (data instanceof FormData) body = data;
    else {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify({ ...data, widget_session_id: session.widget });
    }
    try {
      return await json(url.href, signal, {
        method: data ? "POST" : "GET",
        headers,
        body,
      });
    } catch (error) {
      if (!signal.aborted) token = undefined;
      throw error;
    }
  }

  async function uploadImages(images: File[], signal: AbortSignal) {
    const ids: string[] = [];
    const names: string[] = [];
    try {
      for (const image of images) {
        signal.throwIfAborted();
        const body = new FormData();
        body.set("widget_session_id", session.widget);
        const name = `image-${ids.length + 1}.${image.type.split("/")[1]}`;
        body.set("file", image, name);
        const upload = uploadReceipt.parse(
          await request("attachments", signal, body),
        );
        if (ids.includes(upload.id)) throw new UploadError();
        ids.push(upload.id);
        names.push(name);
      }
    } catch {
      throw new UploadError();
    }
    return { ids, names };
  }

  return {
    cachedImage: cache.load,
    clearImages: cache.clear,
    ownsSession(current: SupportSession | null) {
      return (
        current?.widget === session.widget &&
        current.contact === session.contact
      );
    },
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
              ...(row.author_type === "customer"
                ? { imageSlots: customerImageSlots(row.attachments) }
                : replyPictures(row.rich_content, row.attachments)),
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
    async send(
      id: string | null,
      text: string,
      signal: AbortSignal,
      images: File[] = [],
    ) {
      const content = text.trim();
      if (
        (!content && !images.length) ||
        text.length > messageLimit ||
        images.length > maxImages ||
        images.some(
          (f) =>
            !f.size ||
            f.size > maxImageBytes ||
            !imageTypes.split(",").includes(f.type),
        )
      )
        throw new Error("Invalid message");
      const ticket = ticketId.nullable().parse(id);
      const generation = images.length ? await cache.generation() : null;
      const { ids, names } = await uploadImages(images, signal);
      signal.throwIfAborted();
      const result = receipt.parse(
        await request("message", signal, {
          message: content,
          ...(ids.length ? { attachment_ids: ids } : {}),
          ticket_id: ticket,
          distinct_id: session.contact,
          traits: { name: null, email: null },
        }),
      );
      if (id && result.ticket_id !== id) throw new Error("Unexpected ticket");
      if (generation !== null && !signal.aborted)
        await cache.save(
          result.ticket_id,
          result.message_id,
          images,
          generation,
        );
      const sent: Message = {
        id: result.message_id,
        author: "me",
        ...(images.length ? { pictures: images } : {}),
        text: [content, names.join("\n")].filter(Boolean).join("\n\n"),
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
