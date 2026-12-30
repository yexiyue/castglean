const KNOWN_STATIC_ROUTES = new Set([
  "/",
  "/setup",
  "/import",
  "/models",
  "/settings",
  "/voices",
  "/voices/design",
  "/voices/clone",
]);

export function sanitizeRoutePath(rawPath: string): string {
  const withoutHash = rawPath.split("#")[0] ?? "/";
  const withoutQuery = withoutHash.split("?")[0] ?? "/";
  const normalized =
    withoutQuery.length > 1
      ? withoutQuery.replace(/\/+$/, "")
      : withoutQuery || "/";

  if (KNOWN_STATIC_ROUTES.has(normalized)) {
    return normalized;
  }
  if (/^\/project\/[^/]+(?:\/.*)?$/.test(normalized)) {
    return "/project/:id";
  }
  return "/other";
}

export function isFixtureWindow(): boolean {
  if (typeof window === "undefined") return true;
  const search = window.location?.search ?? "";
  return search.includes("fixture") || search.includes("onboardingCompleted");
}
