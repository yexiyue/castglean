import { createFileRoute } from "@tanstack/react-router";
import { VoiceStudioPage } from "@/components/voices/voice-studio-page";

export const Route = createFileRoute("/voices/new")({
  validateSearch: (
    search: Record<string, unknown>,
  ): { model?: string; entry?: "setup" | "library" | "project" } => ({
    entry:
      search.entry === "setup" ||
      search.entry === "library" ||
      search.entry === "project"
        ? search.entry
        : undefined,
    model: typeof search.model === "string" ? search.model : undefined,
  }),
  component: VoiceStudioPage,
});
