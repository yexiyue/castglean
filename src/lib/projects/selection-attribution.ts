import { z } from "zod";

const byte = z.number().int().nonnegative().max(0xffffffff);

export const selectionAttributionSuggestion = z.object({
  target: z.object({
    source: z.object({
      projectId: z.string(),
      chapterId: z.string(),
      sourceId: z.string(),
      sha256: z.string(),
      start: byte,
      end: byte,
    }),
    range: z.object({ start: byte, end: byte }),
    revision: byte,
  }),
  kind: z.enum(["speech", "thought", "narration"]).nullable(),
  speaker: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("narrator") }),
      z.object({ type: z.literal("existing"), character_id: z.string() }),
      z.object({ type: z.literal("new"), name: z.string() }),
    ])
    .nullable(),
  reason: z.string().min(1).max(1400),
});

export type SelectionAttributionSuggestion = z.infer<
  typeof selectionAttributionSuggestion
>;
