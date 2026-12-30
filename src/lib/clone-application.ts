import type { BindingTarget } from "./bindings";

// These objects live only in the desktop session. History carries a random ticket.
export type CloneOrigin = {
  projectId: string;
  projectRevision: number;
  target: BindingTarget;
  label: string;
};
export type CloneChoice = {
  voiceId: string;
  model?: string;
};
export type SavedClone = {
  voiceId: string;
  origin: CloneOrigin | null;
  unheard: boolean;
};
export type CloneReview = CloneChoice & {
  ticket: string;
  projectId: string;
  target: BindingTarget;
  projectRevision?: number;
};

export function stageCloneReview(
  session: Record<string, unknown>,
  projectId: string,
  voice: CloneChoice,
  origin?: CloneOrigin,
) {
  const ticket = crypto.randomUUID();
  const original = origin?.projectId === projectId ? origin : undefined;
  session.pendingClone = {
    ...voice,
    ticket,
    projectId,
    target: original?.target ?? { kind: "narrator" },
    projectRevision: original?.projectRevision,
  } satisfies CloneReview;
  return ticket;
}
