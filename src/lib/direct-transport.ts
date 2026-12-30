import { version } from "../../package.json";
import type { DesktopPlatform } from "./bindings";
import { z } from "zod";
import {
  cloneProperties,
  isCloneEvent,
  type CloneAnalyticsEvents,
} from "./clone-analytics";
import { desktopPostHogConfig } from "./posthog-config";

// The SDK may apply a server clock offset. Import intent and Rust's
// project_imported must both use the device clock, even on a slow network.
const activation = {
  import_preview_ready: z.strictObject({ multiple: z.boolean() }),
  import_submitted: z.strictObject({
    multiple: z.boolean(),
    append: z.boolean(),
  }),
  import_failed: z.strictObject({
    stage: z.enum(["preview", "create", "restore", "commit"]),
  }),
  setup_skipped_all: z.strictObject({ first_run: z.boolean() }),
};
export type DirectEvents = CloneAnalyticsEvents & {
  [K in keyof typeof activation]: z.infer<(typeof activation)[K]>;
};
export const isDirectEvent = (event: string) =>
  Object.hasOwn(activation, event) || isCloneEvent(event);

function directProperties(event: string, properties: unknown) {
  if (!Object.hasOwn(activation, event))
    return cloneProperties(event, properties);
  return activation[event as keyof typeof activation].safeParse(properties)
    .data;
}

// Bypass the SDK retry queue. A queued payload could outlive the consent
// that allowed it, even with request batching and session replay disabled.
const pending = new Set<AbortController>();
const MAX_IN_FLIGHT = 32;
let platform: DesktopPlatform | undefined;
let internal = false;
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

/** The host owns this flag (saved preference or TALETWILL_ANALYTICS_INTERNAL). */
export function observeInternalInstall(value: boolean) {
  internal = value;
}

export function desktopContext() {
  return {
    surface: "desktop",
    channel,
    os: platform,
    app_version: version,
    is_internal: internal,
  };
}

export function cancelDirectRequests() {
  for (const request of pending) request.abort();
  pending.clear();
}

export function sendDirectEvent(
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
    const safe = directProperties(event, properties);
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
