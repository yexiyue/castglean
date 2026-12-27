import { isTauri } from "@tauri-apps/api/core";

export const US_INGEST = "https://us.i.posthog.com";

function readEnv(
  name: "VITE_PUBLIC_POSTHOG_KEY" | "VITE_PUBLIC_POSTHOG_HOST",
): string {
  const value = import.meta.env[name];
  return typeof value === "string" ? value.trim() : "";
}

function isFixtureOrTestRuntime(): boolean {
  if (import.meta.env.DEV || import.meta.env.MODE === "test") return true;
  if (typeof window === "undefined") return true;
  const search = window.location?.search ?? "";
  return search.includes("fixture") || search.includes("onboardingCompleted");
}

export function desktopPostHogConfig() {
  if (!isTauri() || isFixtureOrTestRuntime()) return null;
  const apiKey = readEnv("VITE_PUBLIC_POSTHOG_KEY");
  if (!apiKey) return null;
  const apiHost = readEnv("VITE_PUBLIC_POSTHOG_HOST") || US_INGEST;
  return { apiKey, apiHost };
}

// Widget and flag requests go directly to the US endpoint. Never forward a proxy key.
export function usDesktopProjectKey() {
  const config = desktopPostHogConfig();
  if (config?.apiHost.replace(/\/+$/, "") !== US_INGEST) return null;
  return /^phc_\w+$/.test(config.apiKey) ? config.apiKey : null;
}
