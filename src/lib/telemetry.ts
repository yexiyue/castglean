import { isTauri } from "@tauri-apps/api/core";
import posthog from "posthog-js/dist/module.no-external";
import type {
  BatchEdit,
  ChapterAudioMode,
  ListeningStorageScope,
  TelemetryPreferences_Serialize,
} from "@/lib/bindings";
import { version } from "../../package.json";

const DEFAULT_POSTHOG_HOST = "https://us.i.posthog.com";
const KNOWN_STATIC_ROUTES = new Set([
  "/",
  "/setup",
  "/import",
  "/models",
  "/settings",
  "/voices",
  "/voices/new",
]);

export type FrontendExceptionCategory =
  | "script_error"
  | "unhandled_rejection"
  | "render_error";

export type SetupEndpointType = "official" | "mirror" | "custom";

export type ListeningContext = { mode: ChapterAudioMode; batch: boolean };
export type QueueAction =
  | BatchEdit["kind"]
  | "prepare"
  | "listen"
  | "pause"
  | "continue";
export type FrontendAnalyticsEvents = {
  listening_chapter_selected: {
    entry: "directory" | "queue" | "transport";
    action: "play" | "restart" | "resume";
  };
  listening_started: ListeningContext;
  listening_milestone: { minutes: 1 | 5 | 15 };
  listening_finished: ListeningContext;
  listening_buffering: ListeningContext;
  listening_playback_failed: ListeningContext & { reason: "plan" | "media" };
  listening_queue_opened: { has_batch: boolean };
  listening_queue_action: { action: QueueAction };
  listening_queue_result: {
    action: QueueAction;
    outcome: "success" | "failed";
  };
  listening_history_changed: { action: "finish" | "reset" };
  listening_ahead_changed: {
    window: "off" | "one" | "three" | "five" | "custom";
  };
  listening_timer_set: {
    timer_type: "minutes" | "chapters";
    stop_generation: boolean;
  };
  listening_cleanup: {
    scope: ListeningStorageScope;
    outcome: "success" | "partial" | "failed";
  };

  setup_started: Record<string, never>;
  setup_step_viewed: { step: number; step_name: string };
  setup_endpoint_saved: { endpoint_type: SetupEndpointType };
  setup_completed: {
    speech_models_ready: number;
    llm_configured: boolean;
    action: "import_first_book" | "enter_library" | "finish";
  };
  setup_skipped: { step: number; step_name: string };
  casting_blind_compare_used: { action: "generate" | "vote" };
  book_mode_guide_shown: {
    trigger: "first_open" | "manual_settings";
    llm_configured: boolean;
  };
  book_mode_selected: {
    mode: "single_voice" | "multi_role";
    trigger: "first_open" | "manual_settings";
    changed: boolean;
  };
  book_mode_guide_skipped: {
    llm_configured: boolean;
  };
};

interface RuntimeState {
  initialized: boolean;
  analyticsEnabled: boolean;
  errorReportingEnabled: boolean;
  installId: string | null;
}

const runtime: RuntimeState = {
  initialized: false,
  analyticsEnabled: false,
  errorReportingEnabled: false,
  installId: null,
};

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

export function sanitizeErrorStack(rawStack: string | undefined): string {
  if (!rawStack) return "";
  // Error messages and function names can include book text. Keep frame positions only.
  return rawStack
    .split("\n")
    .flatMap((line) => {
      const location = /:(\d{1,9}:\d{1,9})\)?\s*$/.exec(line);
      if (!location) return [];
      const origin = /(?:https?|tauri|asset|file):\/\//i.test(line)
        ? "<app>"
        : "<path>";
      return [`${origin}:${location[1]}`];
    })
    .slice(0, 8)
    .join("\n");
}

export function classifyEndpointType(
  endpoint: string | null | undefined,
): SetupEndpointType {
  const trimmed = endpoint?.trim() ?? "";
  if (!trimmed || trimmed.includes("huggingface.co")) return "official";
  if (trimmed.includes("hf-mirror.com")) return "mirror";
  return "custom";
}

function canSend(event: string) {
  if (!runtime.installId) return false;
  if (event === "$exception") return runtime.errorReportingEnabled;
  return (
    runtime.analyticsEnabled &&
    (!event.startsWith("$") || event === "$pageview")
  );
}

function ensurePostHogInitialized(): boolean {
  if (runtime.initialized) {
    return true;
  }
  if (!isTauri() || isFixtureOrTestRuntime()) {
    return false;
  }
  const apiKey = readEnv("VITE_PUBLIC_POSTHOG_KEY");
  if (!apiKey) {
    return false;
  }
  const apiHost = readEnv("VITE_PUBLIC_POSTHOG_HOST") || DEFAULT_POSTHOG_HOST;

  posthog.init(apiKey, {
    api_host: apiHost,
    autocapture: false,
    advanced_disable_flags: true,
    request_batching: false,
    disable_session_recording: true,
    disable_external_dependency_loading: true,
    capture_pageview: false,
    capture_pageleave: false,
    persistence: "localStorage",
    opt_out_capturing_by_default: true,
    person_profiles: "identified_only",
    before_send: (event) => {
      if (!event || !canSend(event.event)) return null;
      const props = event.properties;
      if (props?.source !== "web_frontend") return null;
      const route = sanitizeRoutePath(
        props.route_template ?? window.location.pathname,
      );
      if (props.route_template != null) props.route_template = route;
      props.app_version = version;
      props.analytics_schema = 2;
      props.$current_url = route;
      props.$pathname = route;
      delete event.$set;
      delete event.$set_once;
      // Discard SDK attribution including previous initial URLs and query parameters.
      for (const key of Object.keys(props)) {
        if (
          key.startsWith("$initial_") ||
          [
            "$set",
            "$set_once",
            "$host",
            "$referrer",
            "$referring_domain",
            "$title",
          ].includes(key)
        )
          delete props[key];
      }
      return event;
    },
  });
  runtime.initialized = true;
  return true;
}

export function syncTelemetryState(
  prefs: TelemetryPreferences_Serialize,
  disabled: boolean,
): void {
  const id = disabled ? null : prefs.installId?.trim() || null;
  const analytics = !!id && prefs.analyticsEnabled;
  const errors = !!id && prefs.errorReportingEnabled;
  if (!analytics || id !== runtime.installId)
    listeningTime = newListeningTime();
  runtime.analyticsEnabled = analytics;
  runtime.errorReportingEnabled = errors;
  const nextId = analytics || errors ? id : null;
  if (nextId === runtime.installId) return;
  runtime.installId = null;
  try {
    if (!nextId) {
      if (runtime.initialized) posthog.opt_out_capturing();
    } else if (ensurePostHogInitialized()) {
      posthog.opt_in_capturing();
      posthog.identify(nextId);
      runtime.installId = nextId;
    }
  } catch {
    // Keep reporting disabled on SDK failure. Local preferences must still be usable.
  }
}

function capture(event: string, properties: Record<string, unknown>) {
  if (!canSend(event)) return;
  try {
    posthog.capture(event, { ...properties, source: "web_frontend" });
  } catch {
    // Analytics must never interrupt the user's operation.
  }
}

export function capturePageview(pathname: string): void {
  capture("$pageview", { route_template: sanitizeRoutePath(pathname) });
}

export function captureAnalyticsEvent<K extends keyof FrontendAnalyticsEvents>(
  event: K,
  properties: FrontendAnalyticsEvents[K],
): void {
  capture(event, properties);
}

export async function trackQueueAction(
  action: QueueAction,
  operation: () => Promise<unknown>,
) {
  captureAnalyticsEvent("listening_queue_action", { action });
  let outcome: "success" | "failed" = "failed";
  try {
    await operation();
    outcome = "success";
  } finally {
    captureAnalyticsEvent("listening_queue_result", { action, outcome });
  }
}

// Count only short intervals of confirmed playback, across chapters in one
// app window. Ignore seek jumps, suspended windows and time spent buffering.
const milestones = [1, 5, 15] as const;
function newListeningTime() {
  return {
    elapsed: 0,
    next: 0,
    at: 0,
    position: 0,
    source: null as object | null,
  };
}
let listeningTime = newListeningTime();
export function sampleListeningTime(
  source: object | null,
  position: number,
  now = performance.now(),
) {
  if (!runtime.installId || !runtime.analyticsEnabled) return;
  const clock = listeningTime;
  const minutes = milestones[clock.next];
  if (!minutes) return;
  if (source && source === clock.source) {
    const wall = now - clock.at;
    const media = (position - clock.position) * 1000;
    if (wall > 0 && wall <= 2000 && media > 0 && media <= wall * 4 + 100) {
      clock.elapsed += Math.min(wall, media);
      if (clock.elapsed >= minutes * 60000) {
        clock.next++;
        captureAnalyticsEvent("listening_milestone", { minutes });
      }
    }
  }
  clock.at = now;
  clock.position = position;
  clock.source = source;
}

export function captureFrontendException(
  error: unknown,
  category: FrontendExceptionCategory,
): void {
  if (!runtime.installId || !runtime.errorReportingEnabled) return;
  const name = error instanceof Error ? error.name : "";
  const errName =
    /^(Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error$/.test(name)
      ? name
      : "Error";
  const stack = error instanceof Error ? sanitizeErrorStack(error.stack) : "";
  const route = sanitizeRoutePath(
    typeof window !== "undefined" ? (window.location?.pathname ?? "/") : "/",
  );

  // Never transmit raw error.message because it may contain user text, paths, or credentials.
  capture("$exception", {
    $exception_list: [
      {
        type: errName,
        value: category,
        mechanism: {
          handled: category === "render_error",
          type: category,
        },
      },
    ],
    category,
    error_type: errName,
    sanitized_stack: stack || undefined,
    route_template: route,
  });
}

export function _resetTelemetryRuntimeForTest(): void {
  listeningTime = newListeningTime();
  runtime.initialized = false;
  runtime.analyticsEnabled = false;
  runtime.errorReportingEnabled = false;
  runtime.installId = null;
}
