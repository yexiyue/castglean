import { createFileRoute } from "@tanstack/react-router";
import { VoiceLibrary } from "@/components/voices/voice-library";

export const Route = createFileRoute("/voices/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    officialId?: string;
    model?: string;
    library?: "preset" | "mine" | "official";
  } => ({
    officialId:
      search.library === "official" &&
      typeof search.officialId === "string" &&
      /^[a-z0-9-]{1,64}$/.test(search.officialId)
        ? search.officialId
        : undefined,
    model: typeof search.model === "string" ? search.model : undefined,
    library:
      search.library === "mine" || search.library === "official"
        ? search.library
        : "preset",
  }),
  component: VoiceLibrary,
});
