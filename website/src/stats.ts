import type { PostHog } from "posthog-js";
let client: PostHog | undefined;
const key = import.meta.env.PUBLIC_POSTHOG_KEY;
const choice = "taletwill.site.analytics";
export function track(action: string, properties: Record<string, string> = {}) {
  client?.capture("website_" + action, {
    ...properties,
    surface: "website",
    locale: document.documentElement.lang,
    release_version: document.body.dataset.release,
  });
}
export async function start() {
  if (!key || localStorage.getItem(choice) !== "yes" || client) return;
  const { default: ph } = await import("posthog-js");
  if (localStorage.getItem(choice) !== "yes" || client) return;
  client = ph.init(key, {
    api_host: import.meta.env.PUBLIC_POSTHOG_HOST || "https://us.i.posthog.com",
    autocapture: false,
    capture_pageview: false,
    capture_pageleave: false,
    disable_session_recording: true,
    person_profiles: "never",
    disable_surveys: true,
    disable_external_dependency_loading: true,
    persistence: "memory",
    before_send: (event) => {
      if (event?.properties) {
        event.properties.$current_url = location.origin + location.pathname;
        delete event.properties.$referrer;
      }
      return event;
    },
  });
  track("page_viewed");
}
export function consent(ok: boolean) {
  localStorage.setItem(choice, ok ? "yes" : "no");
  if (ok) void start();
  else {
    client?.reset();
    client = undefined;
  }
}
export function enabled() {
  return !!key && localStorage.getItem(choice) === "yes";
}
