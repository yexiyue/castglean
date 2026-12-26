import { z } from "zod";
import { useModelResources } from "@/hooks/use-model-resources";

const itemSchema = z.object({
  id: z.string(),
  targetName: z.string(),
  text: z.string(),
  resource: z.unknown(),
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("directory"),
      label: z.string(),
      model: z.string(),
      backend: z.string(),
      device: z.string(),
    }),
    z.object({
      kind: z.literal("design"),
      engine: z.string(),
      description: z.string(),
      device: z.string(),
    }),
  ]),
});
export const metadataSchema = z.object({
  retry: z.boolean().optional(),
  castingAuditionPlan: z.object({ items: z.array(itemSchema).min(1) }),
});

type AuditionItem = z.infer<typeof itemSchema>;

export type AuditionChoice = AuditionItem & {
  modelName: string;
  limit: number;
  invalid: boolean;
  available: boolean;
  checked: boolean;
  words: string;
};

export function invalidWords(text: string, limit: number) {
  const value = text.trim();
  return !value || value.includes("\0") || Array.from(value).length > limit;
}

/** Model readiness is live. The original approval still fixes the voice and device. */
export function useCastingResources(
  items: AuditionItem[],
  draft: {
    selected: Record<string, boolean>;
    texts: Record<string, string>;
  },
) {
  const models = useModelResources("all");
  const loading = models.loading;
  const choices: AuditionChoice[] = items.map((item) => {
    const { source, id, resource } = item;
    const model =
      source.kind === "directory"
        ? models.entries.find(
            (m) =>
              m.purpose === "speech" &&
              m.backend === source.backend &&
              m.model === source.model,
          )
        : models.entries.find(
            (m) => m.purpose === "design" && m.model === source.engine,
          );
    const available = model
      ? model.resource === "Ready" &&
        model.available_devices.some((device) => device === source.device)
      : loading && resource === "Ready";
    const limit = model?.design
      ? Math.min(model.design.text_max_chars, 500)
      : 500;
    const words = draft.texts[id] ?? item.text;
    return {
      ...item,
      modelName:
        model?.name ??
        (source.kind === "directory"
          ? `${source.backend} / ${source.model}`
          : source.engine),
      limit,
      invalid: invalidWords(words, limit),
      available,
      // Do not add a newly downloaded model to a user's existing batch.
      checked:
        available &&
        (items.length === 1 || (draft.selected[id] ?? resource === "Ready")),
      words,
    };
  });
  return {
    choices,
    loading,
    error: !!models.error,
    refresh: models.refresh,
  };
}
