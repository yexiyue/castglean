import type { DescriptionTarget, ModelSelection } from "@/lib/bindings";

export function descriptionTarget(
  snapshot: {
    defaultModel?: ModelSelection | null;
    connections: { id: string; revision: number }[];
  } | null,
): DescriptionTarget | null {
  const model = snapshot?.defaultModel;
  if (!model) return null;
  const connection = snapshot.connections.find(
    (item) => item.id === model.connectionId,
  );
  return connection ? { model, revision: connection.revision } : null;
}

// Editing an endpoint can leave both IDs unchanged.
export function sameTarget(
  a: DescriptionTarget | null,
  b: DescriptionTarget | null,
) {
  return (
    !!a &&
    !!b &&
    a.model.connectionId === b.model.connectionId &&
    a.model.modelId === b.model.modelId &&
    a.revision === b.revision
  );
}
