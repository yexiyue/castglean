import type { PostHog } from "posthog-js/dist/module.no-external";

const key = import.meta.env.PUBLIC_POSTHOG_KEY;
const choice = "taletwill.site.analytics";
const session = "taletwill.site.session";
let client: PostHog | undefined;
let ready = false;
let storageBlocked = false;

type Action =
  | "page_viewed"
  | "demo_link_clicked"
  | "demo_play_requested"
  | "demo_mode_changed"
  | "demo_started"
  | "demo_completed"
  | "demo_failed"
  | "download_menu_opened"
  | "download_details_clicked"
  | "download_clicked"
  | "github_clicked";

function preference() {
  if (!key || storageBlocked) return undefined;
  try {
    const value = localStorage.getItem(choice);
    return value === "yes" || value === "no" ? value : null;
  } catch {
    return undefined;
  }
}

function enabled() {
  return preference() === "yes";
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

async function start() {
  if (!enabled() || ready) return;
  try {
    const id = sessionStorage.getItem(session) || crypto.randomUUID();
    sessionStorage.setItem(session, id);
    const { default: ph } = await import("posthog-js/dist/module.no-external");
    if (!enabled() || ready) return;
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

export function watchConsent(render: (value: ReturnType<typeof preference>) => void) {
  const sync = () => {
    const value = preference();
    render(value);
    if (value === "yes") {
      void start();
    } else {
      ready = false;
      client?.reset(true);
      try {
        sessionStorage.removeItem(session);
      } catch {
        // Storage can be disabled by the browser.
      }
    }
  };

  window.addEventListener("storage", (event) => {
    if (event.key === choice || event.key === null) sync();
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) sync();
  });
  sync();

  return (allow: boolean) => {
    try {
      localStorage.setItem(choice, allow ? "yes" : "no");
    } catch {
      storageBlocked = true;
    }
    sync();
  };
}
