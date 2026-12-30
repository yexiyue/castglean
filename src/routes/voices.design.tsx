import { createFileRoute } from "@tanstack/react-router";
import { VoiceDesignPage } from "@/components/voices/voice-design-page";

export const Route = createFileRoute("/voices/design")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { entry?: "library"; library?: "library" } => ({
    entry: search.entry === "library" ? "library" : undefined,
    library: search.library === "library" ? "library" : undefined,
  }),
  component: VoiceDesignPage,
});
