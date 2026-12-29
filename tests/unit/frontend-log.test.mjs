import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commands, events } from "../../src/lib/bindings";
import {
  reportFrontendFault,
  setupFrontendLogging,
} from "../../src/lib/frontend-log";

const subscribe = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({ listen: subscribe }));
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

const listeners = {};
beforeEach(() => {
  vi.stubGlobal("window", {
    location: { pathname: "/project/private", search: "" },
    addEventListener: (event, listener) => {
      listeners[event] = listener;
    },
  });
  invoke.mockReset().mockResolvedValue(undefined);
  setupFrontendLogging();
});
afterEach(() => vi.unstubAllGlobals());

test("a caught and rethrown error produces a single sanitized report", () => {
  const error = new TypeError("private text");
  error.stack = "Error: private\n at private (file:///private.txt:12:34)";
  reportFrontendFault("route_error", error);
  listeners.error({ error });
  listeners.unhandledrejection({ reason: error });
  expect(invoke.mock.calls).toEqual([
    [
      "frontend_log",
      {
        fault: {
          kind: "webview",
          category: "route_error",
          error_type: "TypeError",
          route: "/project/:id",
          frames: [],
          stack: "<app>:12:34",
        },
      },
    ],
  ]);
});

test("reusing an Error for a later attempt does not suppress it forever", () => {
  const failure = new Error("private");
  reportFrontendFault("assistant_error", failure);
  listeners.error({ error: failure });
  const clock = vi
    .spyOn(performance, "now")
    .mockReturnValue(performance.now() + 1100);
  reportFrontendFault("assistant_error", failure);
  clock.mockRestore();
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("generated commands preserve rejection and never forward arguments or error text", async () => {
  invoke
    .mockRejectedValueOnce("write_failed")
    .mockRejectedValueOnce(new Error("broken bridge"));
  const pending = commands.localProjectDelete("private");
  await expect(pending).rejects.toBe("write_failed");
  listeners.unhandledrejection({ reason: "write_failed", promise: pending });
  expect(invoke.mock.calls.slice(1)).toEqual([
    [
      "frontend_log",
      {
        fault: {
          kind: "ipc",
          command: "local_project_delete",
          reason: "storage",
        },
      },
    ],
  ]);
});

test("async wrappers retain one report per IPC attempt even for string codes", async () => {
  const remove = async () => commands.localProjectDelete("private");
  for (let i = 0; i < 2; i++) {
    invoke.mockRejectedValueOnce("write_failed");
    const wrapper = remove();
    await expect(wrapper).rejects.toBe("write_failed");
    listeners.unhandledrejection({ reason: "write_failed", promise: wrapper });
  }
  expect(
    invoke.mock.calls.filter(([name]) => name === "frontend_log"),
  ).toHaveLength(2);
  const clock = vi
    .spyOn(performance, "now")
    .mockReturnValue(performance.now() + 1100);
  listeners.unhandledrejection({ reason: "write_failed" });
  clock.mockRestore();
  expect(invoke.mock.calls.at(-1)[1].fault.category).toBe(
    "unhandled_rejection",
  );
});

test("intentional cancellation and diagnostics never recurse", async () => {
  invoke.mockRejectedValueOnce("cancelled");
  await expect(commands.localSourceSelect()).rejects.toBe("cancelled");
  invoke.mockRejectedValueOnce(new Error("offline"));
  await expect(commands.frontendLog({})).rejects.toThrow("offline");
  expect(invoke).toHaveBeenCalledTimes(2);
});

test("an IPC error object is not reported again by a route boundary", async () => {
  const cause = new Error("private");
  invoke.mockRejectedValueOnce(cause);
  await expect(commands.localProjectList()).rejects.toBe(cause);
  reportFrontendFault("route_error", cause);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("private");
});

test("keeps global failures and drops fixture traffic", () => {
  listeners.unhandledrejection({ reason: "private" });
  expect(invoke.mock.calls[0][1].fault.category).toBe("unhandled_rejection");
  window.location.search = "?fixture=desktop";
  listeners.error({ error: new Error("private") });
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("private");
});

test("shared event subscriptions preserve rejection and report only the registered event", async () => {
  const cause = new Error("private subscription");
  subscribe.mockRejectedValueOnce(cause);
  await expect(events.chapterAudioUpdate.listen(() => {})).rejects.toBe(cause);
  expect(invoke.mock.calls).toEqual([
    [
      "frontend_log",
      {
        fault: {
          kind: "ipc",
          command: "chapter-audio-update",
          reason: "transport",
        },
      },
    ],
  ]);
});
