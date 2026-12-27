import type { ModelEntry } from "./bindings";

type Route = Pick<ModelEntry, "backend" | "model">;

// Keep in sync with voices::casting::supports_duration for immediate form feedback.
export function referenceLimit({ backend, model }: Route) {
  switch (backend) {
    case "qwen":
    case "indextts":
      return 15;
    case "moss":
      return model === "realtime-1.7b" ? 10 : 30;
    case "voxcpm":
    case "omnivoice":
    case "cosyvoice3":
      return 30;
    default:
      return null;
  }
}

export function supportsReference(
  model: Route,
  duration: number | null | undefined,
) {
  const max = referenceLimit(model);
  if (duration == null) return max == null;
  return (
    Number.isFinite(duration) &&
    (max == null ? duration > 0 : duration >= 1 && duration <= max)
  );
}
