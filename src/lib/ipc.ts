import { type InvokeArgs, invoke, isTauri } from "@tauri-apps/api/core";
import { listen as subscribe } from "@tauri-apps/api/event";
import type { FrontendFault_Deserialize as FrontendFault } from "./bindings";
import { isCancellation } from "./cancellation";
import { rememberIpcFailure } from "./fault-propagation";
import { classifyIpcFault } from "./ipc-fault";
import { isFixtureWindow } from "./telemetry-route";

// The diagnostics command must bypass the instrumented transport. A broken
// bridge can never recursively report its own failure.
export function submitFault(fault: FrontendFault): void {
  try {
    if (!isTauri() || isFixtureWindow()) return;
    void invoke("frontend_log", { fault }).catch(() => {});
  } catch {
    // The WebView may already be shutting down.
  }
}

const observed = new WeakSet<Promise<unknown>>();
export function isIpcPromise(promise: Promise<unknown>) {
  return observed.has(promise);
}

export function invokeCommand<T>(
  command: string,
  args?: InvokeArgs,
): Promise<T> {
  return observe(invoke<T>(command, args), command, classifyIpcFault);
}

export const listen: typeof subscribe = (event, handler, options) =>
  observe(subscribe(event, handler, options), event, (_, error) =>
    isCancellation(error) ? null : "transport",
  );

function observe<T>(
  pending: Promise<T>,
  command: string,
  classify: typeof classifyIpcFault,
): Promise<T> {
  const result = pending.catch((error: unknown) => {
    try {
      rememberIpcFailure(error);
      const reason = classify(command, error);
      if (reason) submitFault({ kind: "ipc", command, reason });
    } catch {
      // Throwing accessors on a rejected value cannot replace the original rejection.
    }
    throw error;
  });
  observed.add(result);
  return result;
}
