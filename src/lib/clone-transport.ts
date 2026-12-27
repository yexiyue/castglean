import { version } from "../../package.json";
import type { DesktopPlatform } from "./bindings";
import { cloneProperties } from "./clone-analytics";
import { desktopPostHogConfig } from "./posthog-config";

// Bypass the SDK retry queue. A queued payload could outlive the consent
// that allowed it, even with request batching and session replay disabled.
const pending = new Set<AbortController>();
const MAX_IN_FLIGHT = 32;
let platform: DesktopPlatform | undefined;
const configured = import.meta.env.TALETWILL_UPDATE_CHANNEL;
const channel =
  configured === "stable" || configured === "candidate"
    ? configured
    : version.includes("-rc.")
      ? "candidate"
      : "stable";

// The native window already reads this. Leave early events unclassified.
export function observeDesktopPlatform(value: DesktopPlatform) {
  if (value === "macos" || value === "windows" || value === "linux")
    platform = value;
}

export function desktopContext() {
  return { surface: "desktop", channel, os: platform, app_version: version };
}

export function cancelCloneRequests() {
  for (const request of pending) request.abort();
  pending.clear();
}

export function sendCloneEvent(
  event: string,
  properties: unknown,
  installId: string,
  route: string,
) {
  if (pending.size >= MAX_IN_FLIGHT) return;
  const request = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    clearTimeout(timer);
    pending.delete(request);
  };
  try {
    const config = desktopPostHogConfig();
    const safe = cloneProperties(event, properties);
    if (!config || !safe) return;
    pending.add(request);
    timer = setTimeout(() => request.abort(), 5000);
    void fetch(`${config.apiHost.replace(/\/+$/, "")}/i/v0/e/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      signal: request.signal,
      body: JSON.stringify({
        api_key: config.apiKey,
        event,
        timestamp: new Date().toISOString(),
        distinct_id: installId,
        properties: {
          $process_person_profile: false,
          source: "web_frontend",
          ...desktopContext(),
          analytics_schema: 2,
          route_template: route,
          ...safe,
        },
      }),
    }).then(release, release);
  } catch {
    release();
  }
}
