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
  type DirectEvents,
  cancelDirectRequests,
  desktopContext,
  isDirectEvent,
  observeInternalInstall,
  sendDirectEvent,
} from "./direct-transport";
import { sanitizeRoutePath } from "./telemetry-route";

export type SetupEndpointType = "official" | "mirror" | "custom";

export type ListeningContext = {
  mode: ChapterAudioMode;
  batch: boolean;
  entry?: "version" | "assistant" | "chapter";
};
export type QueueAction =
  | BatchEdit["kind"]
  | "prepare"
  | "listen"
  | "pause"
  | "continue";
export type FrontendAnalyticsEvents = DirectEvents & {
  listening_recovery_selected: {
    action:
      | "connection"
      | "model"
      | "resources"
      | "casting"
      | "device"
      | "narrator"
      | "resume"
      | "prepare"
      | "parallel"
      | "cancel";
  };
  listening_chapter_selected: {
    entry: "directory" | "queue" | "transport" | "chapter" | "assistant";
    action: "play" | "restart" | "resume";
  };
  listening_started: ListeningContext;
  listening_milestone: { minutes: 1 | 5 | 15 };
  listening_finished: ListeningContext;
  listening_buffering: ListeningContext;
  listening_playback_failed: ListeningContext & {
    reason: "request" | "plan" | "media";
  };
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

// posthog-js adds session entry URLs, attribution and device properties before
// before_send. Keep the SDK fields used for delivery and session grouping only.
const sdkFields = new Set([
  "token",
  "$lib",
  "$lib_version",
  "$insert_id",
  "$time",
  "$session_id",
  "$window_id",
  "$pageview_id",
  "$process_person_profile",
  "$is_identified",
]);

// A new event field needs an explicit privacy decision even when the SDK adds
// new default properties. Direct events are validated separately.
type SdkEvents = Omit<FrontendAnalyticsEvents, keyof DirectEvents>;
type EventKeys<T> = T extends object ? keyof T : never;
const analyticsFields = {
  entry: true,
  action: true,
  mode: true,
  batch: true,
  minutes: true,
  reason: true,
  has_batch: true,
  outcome: true,
  window: true,
  timer_type: true,
  stop_generation: true,
  scope: true,
  step: true,
  step_name: true,
  endpoint_type: true,
  trigger: true,
  llm_configured: true,
  changed: true,
} satisfies Record<EventKeys<SdkEvents[keyof SdkEvents]>, true>;

interface RuntimeState {
  initialized: boolean;
  analyticsEnabled: boolean;
  installId: string | null;
  internal: boolean;
}

const runtime: RuntimeState = {
  initialized: false,
  analyticsEnabled: false,
  installId: null,
  internal: false,
};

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
      // Direct events have a dedicated one-shot transport. Never enqueue another copy.
      if (isDirectEvent(event.event)) return null;
      delete event.$unset;
      event.properties = {
        ...Object.fromEntries(
          Object.entries(props).filter(
            ([key]) =>
              sdkFields.has(key) || Object.hasOwn(analyticsFields, key),
          ),
        ),
        distinct_id: runtime.installId,
        source: "web_frontend",
        ...desktopContext(),
        analytics_schema: 2,
        ...(props.route_template != null && { route_template: route }),
        $current_url: route,
        $pathname: route,
      };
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
  internal = false,
): void {
  // Tagging only: never re-identifies, never touches consent or queues.
  runtime.internal = internal;
  observeInternalInstall(internal);
  const id = disabled ? null : prefs.installId?.trim() || null;
  const analytics = !!id && prefs.analyticsEnabled;
  if (!analytics || id !== runtime.installId)
    listeningTime = newListeningTime();
  if (analytics !== runtime.analyticsEnabled || id !== runtime.installId) {
    cloneEpoch++;
    cancelDirectRequests();
  }
  runtime.analyticsEnabled = analytics;
  const nextId = analytics ? id : null;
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
  if (isDirectEvent(event)) {
    if (currentCloneEpoch() === null || !runtime.installId) return;
    sendDirectEvent(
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

export function _resetTelemetryRuntimeForTest(): void {
  cancelDirectRequests();
  listeningTime = newListeningTime();
  runtime.initialized = false;
  runtime.analyticsEnabled = false;
  runtime.installId = null;
  runtime.internal = false;
  observeInternalInstall(false);
}
