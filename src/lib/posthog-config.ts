import { isTauri } from "@tauri-apps/api/core";
import { isFixtureWindow } from "./telemetry-route";

export const US_INGEST = "https://us.i.posthog.com";

function readEnv(
  name: "VITE_PUBLIC_POSTHOG_KEY" | "VITE_PUBLIC_POSTHOG_HOST",
): string {
  const value = import.meta.env[name];
  return typeof value === "string" ? value.trim() : "";
}

export function desktopPostHogConfig() {
  if (
    !isTauri() ||
    import.meta.env.DEV ||
    import.meta.env.MODE === "test" ||
    isFixtureWindow()
  )
    return null;
  const apiKey = readEnv("VITE_PUBLIC_POSTHOG_KEY");
  if (!/^phc_\w+$/.test(apiKey)) return null;
  const apiHost = readEnv("VITE_PUBLIC_POSTHOG_HOST") || US_INGEST;
  try {
    const url = new URL(apiHost);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      apiHost.includes("?") ||
      apiHost.includes("#")
    )
      return null;
    return { apiKey, apiHost };
  } catch {
    return null;
  }
}

// Widget and flag requests go directly to the US endpoint. Never forward a proxy key.
export function usDesktopProjectKey() {
  const config = desktopPostHogConfig();
  if (config?.apiHost.replace(/\/+$/, "") !== US_INGEST) return null;
  return config.apiKey;
}
