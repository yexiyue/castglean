import { desktop, useLocalProjects } from "@/lib/local-projects";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

// Old saved locations open the same in-place importer as the book menu.
export const Route = createFileRoute("/new")({
  validateSearch: (search: Record<string, unknown>) => ({
    draft: typeof search.draft === "string" ? search.draft : undefined,
    append: search.append === true,
  }),
  component: ImportLocation,
});
function ImportLocation() {
  const { draft } = Route.useSearch();
  const { setImportRequest: openImport } = useLocalProjects();
  const navigate = useNavigate();
  useEffect(() => {
    if (desktop) openImport({ kind: "format", draft });
    void navigate({ to: "/", replace: true });
  }, [draft, navigate, openImport]);
  return null;
}
