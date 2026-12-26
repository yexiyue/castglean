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
  if (search.includes("fixture") || search.includes("onboardingCompleted")) {
    return true;
  }
  return false;
}

export function desktopPostHogConfig() {
  if (!isTauri() || isFixtureOrTestRuntime()) return null;
  const apiKey = readEnv("VITE_PUBLIC_POSTHOG_KEY");
  if (!apiKey) return null;
  const apiHost = readEnv("VITE_PUBLIC_POSTHOG_HOST") || US_INGEST;
  return { apiKey, apiHost };
}
