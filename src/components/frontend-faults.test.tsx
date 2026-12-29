import { setupI18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import type { EffectCallback, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reportFrontendFault } from "@/lib/frontend-log";
import { messages as zh } from "@/locales/zh/messages.po";
import { RouteFailure } from "./route-states";
import { ReferenceRecorder } from "./voices/reference-recorder";

const host = vi.hoisted(() => ({
  startVoiceRecording: vi.fn(),
  voiceRecordingStatus: vi.fn(),
  endVoiceRecording: vi.fn(),
  invalidate: vi.fn(),
}));
const effects: EffectCallback[] = [];
let click: () => void;
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useEffect: (effect: EffectCallback) => effects.push(effect),
}));
vi.mock("@/lib/frontend-log", () => ({ reportFrontendFault: vi.fn() }));
vi.mock("@/lib/bindings", () => ({ commands: host }));
vi.mock("@/lib/telemetry", () => ({ currentCloneEpoch: () => null }));
vi.mock("@tanstack/react-router", () => ({
  useRouter: () => host,
  useBlocker: vi.fn(),
  Link: () => null,
}));
vi.mock("./library-sidebar", () => ({ LibrarySidebar: () => null }));
vi.mock("./app-state", () => ({
  AppState: ({ actions }: { actions: ReactNode }) => actions,
}));
vi.mock("./ui/button", () => ({
  buttonVariants: vi.fn(),
  Button: ({ onClick, variant }: { onClick: () => void; variant?: string }) => {
    if (!variant) click = onClick;
    return null;
  },
}));
vi.mock("./voices/voice-player", () => ({
  useVoicePlayer: () => ({ stop: vi.fn(), suspendForRecording: () => vi.fn() }),
}));

function render(children: ReactNode) {
  renderToStaticMarkup(
    <I18nProvider i18n={setupI18n({ locale: "zh", messages: { zh } })}>
      {children}
    </I18nProvider>,
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  effects.length = 0;
});
afterEach(() => {
  vi.useRealTimers();
});

it("reports a route once across effect replay and ignores aborted recovery", async () => {
  const error = new Error("route");
  render(<RouteFailure error={error} reset={vi.fn()} />);
  for (const effect of effects) {
    effect();
    effect();
  }
  host.invalidate.mockRejectedValueOnce(new DOMException("", "AbortError"));
  await click();
  expect(reportFrontendFault).toHaveBeenCalledExactlyOnceWith(
    "route_error",
    error,
  );
});

it.each([
  ["interrupted", 1],
  ["timeout", 1],
  ["limit", 0],
  ["ipc", 0],
])("recording %s produces %i local faults", async (outcome, count) => {
  vi.useFakeTimers();
  host.startVoiceRecording.mockResolvedValue("token");
  host.voiceRecordingStatus.mockResolvedValue({
    seconds: outcome === "timeout" ? 0 : 60,
    finished: outcome !== "timeout",
    interrupted: outcome === "interrupted",
  });
  if (outcome === "ipc")
    host.voiceRecordingStatus.mockRejectedValueOnce(new Error("read"));
  render(
    <ReferenceRecorder
      onBusy={vi.fn()}
      onClose={vi.fn()}
      onRecorded={vi.fn()}
    />,
  );
  click();
  await vi.advanceTimersByTimeAsync(10000);
  expect(host.endVoiceRecording).toHaveBeenCalledTimes(1);
  expect(reportFrontendFault).toHaveBeenCalledTimes(count);
  if (count)
    expect(reportFrontendFault).toHaveBeenCalledWith(
      "recording_error",
      expect.any(Error),
    );
});
