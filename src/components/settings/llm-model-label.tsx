import { cn } from "cn";
import type { LlmModel } from "@/lib/bindings";

type ModelIdentity = Pick<LlmModel, "name" | "modelId">;

export function matchesLlmModel(model: ModelIdentity, query: string) {
  const needle = query.trim().toLowerCase();
  return (
    model.name.toLowerCase().includes(needle) ||
    model.modelId.toLowerCase().includes(needle)
  );
}

export function compactTokens(value: number) {
  const compact = (scaled: number) => Number(scaled.toFixed(1));
  if (value >= 1_000_000) return `${compact(value / 1_000_000)}M`;
  if (value >= 1000) return `${compact(value / 1000)}K`;
  return String(value);
}

export function LlmModelLabel({
  model,
  className,
}: {
  model: ModelIdentity;
  className?: string;
}) {
  return (
    <span className={cn("block min-w-0", className)}>
      <span className="block text-sm/5 font-medium wrap-anywhere">
        {model.name}
      </span>
      {model.modelId !== model.name && (
        <code className="block text-xs/5 font-normal wrap-anywhere text-muted-foreground">
          {model.modelId}
        </code>
      )}
    </span>
  );
}
