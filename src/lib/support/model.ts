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
  createdAt: string;
};

// A confirmed send and the subsequent history fetch can contain the same item.
export function mergeMessages(current: Message[], incoming: Message[]) {
  const byId = new Map(current.map((item) => [item.id, item]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}
