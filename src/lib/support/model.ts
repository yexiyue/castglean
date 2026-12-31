import { maxImageBytes, maxImages } from "./images";
export const messageLimit = 2000;

export type Ticket = {
  id: string;
  preview: string;
  updatedAt: string;
  resolved: boolean;
  unread: boolean;
};

export type Message = {
  id: string;
  author: "me" | "team" | "automated";
  text: string;
  pictures?: (File | string)[];
  imageSlots?: number[];
  unavailable?: string[];
  createdAt: string;
};

// A confirmed send and the subsequent history fetch can contain the same item.
export function mergeMessages(current: Message[], incoming: Message[]) {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const message of incoming) {
    const local = byId.get(message.id);
    byId.set(
      message.id,
      message.author === "me" &&
        local?.author === "me" &&
        local.pictures?.length
        ? { ...message, pictures: local.pictures }
        : message,
    );
  }
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}

// Bound local previews to the same memory budget as one full draft. Older
// messages still have the file names included in the anonymous transcript.
export function appendSent(previous: Message[], sent: Message) {
  const items = [...previous, sent];
  let remaining = maxImages * maxImageBytes;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item.pictures) continue;
    remaining -= item.pictures.reduce(
      (sum, image) => sum + (typeof image === "string" ? 0 : image.size),
      0,
    );
    if (remaining < 0) items[i] = { ...item, pictures: undefined };
  }
  return items;
}
