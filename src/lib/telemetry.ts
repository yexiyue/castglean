import { type CloneAnalyticsEvents, isCloneEvent } from "./clone-analytics";

export type { SetupAction } from "./clone-analytics";

import posthog from "posthog-js/dist/module.no-external";
import type {
  BatchEdit,
  ChapterAudioMode,
  ListeningStorageScope,
  TelemetryPreferences_Serialize,
} from "@/lib/bindings";
import { desktopPostHogConfig } from "@/lib/posthog-config";
import {
  type FrontendExceptionCategory,
  frontendExceptionProperties,
} from "@/lib/telemetry-exception";
import { version } from "../../package.json";
import {
  cancelCloneRequests,
  desktopContext,
  sendCloneEvent,
} from "./clone-transport";

const KNOWN_STATIC_ROUTES = new Set([
  "/",
  "/setup",
  "/import",
  "/models",
  "/settings",
  "/voices",
  "/voices/new",
]);

export type SetupEndpointType = "official" | "mirror" | "custom";

export type ListeningContext = { mode: ChapterAudioMode; batch: boolean };
export type QueueAction =
  | BatchEdit["kind"]
  | "prepare"
  | "listen"
  | "pause"
  | "continue";
export type FrontendAnalyticsEvents = CloneAnalyticsEvents & {
  import_preview_ready: { multiple: boolean };
  import_submitted: { multiple: boolean; append: boolean };
  import_failed: { stage: "preview" | "commit" };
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

  setup_step_viewed: { step: number; step_name: string };
  setup_endpoint_saved: { endpoint_type: SetupEndpointType };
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
  const config = desktopPostHogConfig();
  if (!config) return false;
  const { apiKey, apiHost } = config;

  posthog.init(apiKey, {
    api_host: apiHost,
    autocapture: false,
    capture_exceptions: false,
    advanced_disable_flags: true,
    request_batching: false,
    disable_session_recording: true,
    disable_conversations: true,
    disable_surveys: true,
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
      delete event.$set;
      delete event.$set_once;
      // Clone events have a dedicated one-shot transport. Never enqueue another copy.
      if (isCloneEvent(event.event)) return null;
      if (event.event === "$exception") {
        delete event.$unset;
        // An error-only opt-in must not attach analytics or persisted attribution.
        event.properties = {
          token: props.token,
          distinct_id: runtime.installId,
          $process_person_profile: false,
          source: props.source,
          app_version: version,
          analytics_schema: 2,
          route_template: route,
          $app_namespace: props.$app_namespace,
          $app_version: props.$app_version,
          $exception_level: props.$exception_level,
          $exception_list: props.$exception_list,
          category: props.category,
          error_type: props.error_type,
          sanitized_stack: props.sanitized_stack,
        };
        return event;
      }
      if (props.route_template != null) props.route_template = route;
      Object.assign(props, desktopContext());
      props.analytics_schema = 2;
      props.$current_url = route;
      props.$pathname = route;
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

let cloneEpoch = 0;
export function currentCloneEpoch() {
  return runtime.analyticsEnabled &&
    runtime.installId &&
    globalThis.navigator?.onLine !== false
    ? cloneEpoch
    : null;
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
  if (analytics !== runtime.analyticsEnabled || id !== runtime.installId) {
    cloneEpoch++;
    cancelCloneRequests();
  }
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
  if (isCloneEvent(event)) {
    if (currentCloneEpoch() === null || !runtime.installId) return;
    sendCloneEvent(
      event,
      properties,
      runtime.installId,
      sanitizeRoutePath(window.location.pathname),
    );
    return;
  }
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
  try {
    capture("$exception", {
      ...frontendExceptionProperties(error, category),
      route_template: sanitizeRoutePath(window.location.pathname),
    });
  } catch {
    // A broken stack accessor or injected registry must not cause another error.
  }
}

export function _resetTelemetryRuntimeForTest(): void {
  cancelCloneRequests();
  listeningTime = newListeningTime();
  runtime.initialized = false;
  runtime.analyticsEnabled = false;
  runtime.errorReportingEnabled = false;
  runtime.installId = null;
}
