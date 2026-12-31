import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { EffectCallback } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  AiRequestError,
  AiSubscriptionError,
  DesktopAgent,
  type DesktopTranscriptAgent,
} from "@/lib/ai";
import { reportFrontendFault } from "@/lib/frontend-log";
import { LocalProjectsProvider, useLocalProjects } from "@/lib/local-projects";
import { messages as zh } from "@/locales/zh/messages.po";
import { useAiSession } from "./use-ai-session";
import { useDragImport } from "./use-drag-import";
import { useModelResources } from "./use-model-resources";

const host = vi.hoisted(() => ({
  localSourceRelease: vi.fn(),
  drag: vi.fn(),
  agentHistory: vi.fn(),
  channel: vi.fn(),
  subscribeModelResources: vi.fn(),
}));
const effects: EffectCallback[] = [];
let runtime: { agent: DesktopTranscriptAgent; onError: (error: Error) => void };
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => effects.push(effect),
  useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));
vi.mock("@/lib/frontend-log", () => ({ reportFrontendFault: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  Channel: class {
    constructor() {
      host.channel();
    }
  },
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: host.drag }),
}));
vi.mock("@tanstack/react-router", () => ({ useRouter: vi.fn() }));
vi.mock("@/lib/desktop-session", () => ({
  useDesktopSession: () => ({ workspace: () => ({}) }),
  useWorkspaceState: (_: string, _key: string, value: unknown) => [
    value,
    vi.fn(),
  ],
}));
vi.mock("@/lib/bindings", () => ({ commands: host }));
vi.mock("@assistant-ui/react-ag-ui", () => ({
  useAgUiRuntime: (options: typeof runtime) => {
    runtime = options;
    return { thread: { getState: () => ({ isRunning: false }) } };
  },
}));

// Run the real hooks and choose when a subscription settles relative to cleanup.
function Harness<T>({ useHook, output }: { useHook: () => T; output: T[] }) {
  output.push(useHook());
  return null;
}
function render<T>(useHook: () => T) {
  const output: T[] = [];
  renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh } })}>
      <Harness useHook={useHook} output={output} />
    </I18nProvider>,
  );
  return output[0];
}
beforeEach(() => {
  vi.clearAllMocks();
  effects.length = 0;
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("distinguishes registration failures for book and clone drop targets", async () => {
  const book = new Error("book");
  const clone = new Error("clone");
  host.drag.mockRejectedValueOnce(book).mockRejectedValueOnce(clone);
  render(() => {
    useDragImport(vi.fn());
    useDragImport(vi.fn(), "clone_error");
  });
  const stops = effects.map((effect) => effect());
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reportFrontendFault).toHaveBeenCalledTimes(2);
  expect(reportFrontendFault).toHaveBeenCalledWith("clone_error", clone);
  expect(reportFrontendFault).toHaveBeenCalledWith("import_error", book);
  for (const stop of stops) stop?.();
});

it("ignores registration failure after teardown and active cancellation", async () => {
  host.drag.mockRejectedValueOnce(new Error("retired"));
  host.drag.mockRejectedValueOnce(new DOMException("", "AbortError"));
  render(() => useDragImport(vi.fn()));
  for (const effect of effects.splice(0)) effect()?.();
  render(() => useDragImport(vi.fn()));
  for (const effect of effects) effect();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reportFrontendFault).not.toHaveBeenCalled();
});

it("can retry a model channel construction failure without double reporting a command failure", async () => {
  const error = new Error("channel");
  host.channel.mockImplementationOnce(() => {
    throw error;
  });
  const { refresh } = render(useModelResources);
  await refresh();
  expect(render(useModelResources).error).toBe("resource_read_failed");
  host.subscribeModelResources.mockRejectedValueOnce(new Error("ipc"));
  await refresh();
  expect(host.subscribeModelResources).toHaveBeenCalledOnce();
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "model_subscription_error",
    error,
  );
});

it("distinguishes unavailable import storage from invalid cache and release IPC", async () => {
  const output: ReturnType<typeof useLocalProjects>[] = [];
  renderToStaticMarkup(
    <LocalProjectsProvider>
      <Harness useHook={useLocalProjects} output={output} />
    </LocalProjectsProvider>,
  );
  const { prepareImportSelections } = output[0];
  const error = new DOMException("", "SecurityError");
  const getItem = vi
    .fn()
    .mockImplementationOnce(() => {
      throw error;
    })
    .mockReturnValueOnce('["source"]')
    .mockReturnValueOnce("invalid");
  vi.stubGlobal("sessionStorage", { getItem, removeItem: vi.fn() });
  await expect(prepareImportSelections()).rejects.toBe(error);
  host.localSourceRelease.mockRejectedValueOnce("storage_failed");
  await expect(prepareImportSelections()).rejects.toBe("storage_failed");
  await prepareImportSelections();
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "import_error",
    error,
  );
});

it("separates local AI failures from commands, cancellation and host failure replay", async () => {
  const session = render(() =>
    useAiSession({
      projectId: "p",
      title: "",
      binding: () => null,
      failureText: "",
    }),
  );
  runtime.onError(new AiRequestError("", "busy"));
  runtime.onError(new AiSubscriptionError("", new Error("ipc")));
  runtime.onError(new DOMException("", "AbortError"));
  host.agentHistory.mockRejectedValueOnce(new Error("ipc"));
  await session.refresh();
  const connect = vi
    .spyOn(DesktopAgent.prototype, "connectAgent")
    .mockResolvedValue({ result: null, newMessages: [] });
  await runtime.agent.connectAgent(
    {},
    {
      onRunErrorEvent: ({ event }) =>
        runtime.onError(
          Object.assign(new Error("replay"), { code: event.code }),
        ),
    },
  );
  const replay = connect.mock.calls[0][1]?.onRunErrorEvent;
  if (!replay) throw new Error("missing replay subscriber");
  await replay({
    event: { type: "RUN_ERROR", message: "failure" },
  } as Parameters<typeof replay>[0]);
  const error = new Error("runtime");
  runtime.onError(error);
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "assistant_error",
    error,
  );
  const restore = new Error("local restore");
  host.agentHistory.mockResolvedValueOnce({ session: { projectId: "p" } });
  vi.spyOn(runtime.agent, "restore").mockImplementationOnce(() => {
    throw restore;
  });
  await session.refresh();
  expect(reportFrontendFault).toHaveBeenLastCalledWith(
    "assistant_error",
    restore,
  );
});

it("routes native drops to feedback only inside the composer and never imports behind it", () => {
  const book = vi.fn();
  const images = vi.fn();
  const closest = vi.fn().mockReturnValue(true);
  const elementFromPoint = vi.fn(() => ({ closest }));
  vi.stubGlobal("document", { querySelector: () => true, elementFromPoint });
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  host.drag.mockResolvedValue(vi.fn());
  render(() => {
    useDragImport(book);
    useDragImport(images, "support");
  });
  const stops = effects.map((effect) => effect());
  function drop() {
    for (const [handler] of host.drag.mock.calls)
      handler({
        payload: { type: "drop", paths: ["a.png"], position: { x: 40, y: 80 } },
      });
  }
  drop();
  expect(elementFromPoint).toHaveBeenCalledWith(20, 40);
  expect(images).toHaveBeenCalledTimes(1);
  expect(book).not.toHaveBeenCalled();
  closest.mockReturnValue(null);
  drop();
  expect(images).toHaveBeenCalledTimes(1);
  expect(book).not.toHaveBeenCalled();
  for (const stop of stops) stop?.();
});
