import type { FrontendCategory } from "./bindings";
import { isCancellation } from "./cancellation";
import { claimFrontendFault } from "./fault-propagation";
import { isIpcPromise, submitFault } from "./ipc";
import { projectException } from "./telemetry-exception";
import { sanitizeRoutePath } from "./telemetry-route";

export function reportFrontendFault(
  category: FrontendCategory,
  error: unknown,
  playbackId?: string,
): void {
  try {
    if (isCancellation(error) || !claimFrontendFault(error)) return;
    submitFault({
      kind: "webview",
      category,
      ...(playbackId && { playback_id: playbackId }),
      route: sanitizeRoutePath(window.location.pathname),
      ...projectException(error),
    });
  } catch {
    // Diagnostics must not mask a render or media failure.
  }
}

let installed = false;
export function setupFrontendLogging(): void {
  if (installed) return;
  installed = true;
  window.addEventListener("error", (event) => {
    reportFrontendFault("script_error", event.error);
  });
  window.addEventListener("unhandledrejection", (event) => {
    if (!isIpcPromise(event.promise)) {
      reportFrontendFault("unhandled_rejection", event.reason);
    }
  });
}
