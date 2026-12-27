import { createFileRoute } from "@tanstack/react-router";
import { VoiceLibrary } from "@/components/voices/voice-library";

export const Route = createFileRoute("/voices/")({
  validateSearch: (
    search: Record<string, unknown>,
  ): {
    officialId?: string;
    catalog?: boolean;
    model?: string;
    library?: "preset" | "library";
  } => {
    const officialId =
      typeof search.officialId === "string" &&
      /^[a-z0-9-]{1,64}$/.test(search.officialId)
        ? search.officialId
        : undefined;
    return {
      officialId,
      catalog: search.catalog === true || undefined,
      model: typeof search.model === "string" ? search.model : undefined,
      library:
        search.library === "library" || officialId ? "library" : "preset",
    };
  },
  component: VoiceLibrary,
});
