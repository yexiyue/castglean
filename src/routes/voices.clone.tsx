import { createFileRoute } from "@tanstack/react-router";
import { VoiceClonePage } from "@/components/voices/voice-clone-page";

export const Route = createFileRoute("/voices/clone")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    library?: "library";
    model?: string;
    entry?: "setup" | "library" | "project";
  } => ({
    library: search.library === "library" ? "library" : undefined,
    entry:
      search.entry === "setup" ||
      search.entry === "library" ||
      search.entry === "project"
        ? search.entry
        : undefined,
    model: typeof search.model === "string" ? search.model : undefined,
  }),
  component: VoiceClonePage,
});
