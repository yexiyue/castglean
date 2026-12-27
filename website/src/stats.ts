import type { PostHog } from "posthog-js/dist/module.no-external";

const key = import.meta.env.PUBLIC_POSTHOG_KEY;
const choice = "taletwill.site.analytics";
const session = "taletwill.site.session";
let client: PostHog | undefined;
let ready = false;

type Action =
  | "page_viewed"
  | "demo_mode_changed"
  | "demo_started"
  | "demo_completed"
  | "demo_failed"
  | "download_menu_opened"
  | "download_details_clicked"
  | "download_clicked"
  | "github_clicked";

export function enabled() {
  try {
    return !!key && localStorage.getItem(choice) === "yes";
  } catch {
    return false;
  }
}

export function track(action: Action, properties: Record<string, string> = {}) {
  if (!enabled()) return;
  if (!ready) {
    void start().then(() => {
      if (ready) track(action, properties);
    });
    return;
  }
  client?.capture(
    "website_" + action,
    {
      ...properties,
      surface: "website",
      page: document.body.dataset.page,
      locale: document.documentElement.lang,
      release_version: document.body.dataset.release,
    },
    { send_instantly: true, transport: "sendBeacon" },
  );
}

export async function start() {
  if (!enabled() || ready) return;
  try {
    const { default: ph } = await import("posthog-js/dist/module.no-external");
    if (!enabled() || ready) return;
    // Keep only the anonymous identifier across navigation, never SDK attribution or raw URLs.
    const id = sessionStorage.getItem(session) || crypto.randomUUID();
    sessionStorage.setItem(session, id);
    client ??= ph.init(key, {
      api_host: import.meta.env.PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_exceptions: false,
      advanced_disable_flags: true,
      request_batching: false,
      disable_session_recording: true,
      person_profiles: "never",
      disable_conversations: true,
      disable_surveys: true,
      disable_external_dependency_loading: true,
      persistence: "memory",
      ip: false,
      before_send: (event) => {
        if (!event || !enabled() || !event.event.startsWith("website_")) return null;
        const props = event.properties;
        if (!props) return null;
        delete event.$set;
        delete event.$set_once;
        // Only forward the fields used by the site's aggregate reports.
        event.properties = {
          distinct_id: sessionStorage.getItem(session),
          $process_person_profile: false,
        };
        for (const name of [
          "token",
          "$browser",
          "$os",
          "$device_type",
          "surface",
          "page",
          "locale",
          "release_version",
          "mode",
          "entry",
          "selection",
          "platform",
          "recommended",
        ]) {
          if (props[name] !== undefined) event.properties[name] = props[name];
        }
        return event;
      },
    });
    ready = true;
    track("page_viewed");
  } catch {
    // Analytics are optional even when storage or script loading is blocked.
  }
}

function stop() {
  ready = false;
  sessionStorage.removeItem(session);
  client?.reset(true);
}

export function consent(ok: boolean) {
  try {
    localStorage.setItem(choice, ok ? "yes" : "no");
    if (ok) void start();
    else stop();
  } catch {
    ready = false;
  }
}

if (typeof window !== "undefined")
  window.addEventListener("storage", (event) => {
    if ((event.key === choice || event.key === null) && !enabled()) stop();
  });
