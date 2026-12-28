import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version } from "../../package.json";
import {
  _resetTelemetryRuntimeForTest,
  captureAnalyticsEvent,
  captureFrontendException,
  sampleListeningTime,
  syncTelemetryState,
  trackQueueAction,
} from "./telemetry";

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn(),
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: sdk }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));

const prefs = {
  analyticsEnabled: true,
  errorReportingEnabled: true,
  prompted: true,
  installId: "inst_example",
};
function sample(seconds: number) {
  const source = {};
  for (let i = 0; i <= seconds; i++) sampleListeningTime(source, i, i * 1000);
}

describe("desktop listening telemetry with an offline SDK", () => {
  beforeEach(() => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "mock");
    vi.stubGlobal("window", {
      location: { search: "", pathname: "/project/private" },
    });
  });
  afterEach(() => {
    _resetTelemetryRuntimeForTest();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("excludes fixture and development windows", () => {
    vi.stubEnv("DEV", true);
    syncTelemetryState(prefs, false);
    vi.stubEnv("DEV", false);
    window.location.search = "?fixture=desktop";
    syncTelemetryState(prefs, false);
    expect(sdk.init).not.toHaveBeenCalled();
  });

  it("does not expose SDK location or initial person attributes", () => {
    syncTelemetryState(prefs, false);
    const beforeSend = sdk.init.mock.calls[0][1].before_send;
    const event = beforeSend({
      event: "listening_started",
      properties: {
        source: "web_frontend",
        $session_entry_url: "private",
        $session_entry_pathname: "private",
        $session_entry_referrer: "private",
        $raw_user_agent: "private",
        utm_source: "private",
        $initial_custom: "private",
        $title: "private",
        $host: "private",
        $initial_current_url: "private",
        $pathname: "private",
        $referrer: "private",
        $set_once: { url: "private" },
      },
      $set: { path: "private" },
    });
    expect(JSON.stringify(event)).not.toContain("private");
    expect(event.properties).toMatchObject({
      $pathname: "/project/:id",
      surface: "desktop",
      channel: "stable",
      analytics_schema: 2,
    });
    expect(
      beforeSend({ event: "$opt_in", properties: { source: "web_frontend" } }),
    ).toBeNull();
    expect(
      beforeSend({ event: "listening_started", properties: {} }),
    ).toBeNull();
    const eventFor = (event: string) => ({
      event,
      properties: { source: "web_frontend" },
    });
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false);
    expect(beforeSend(eventFor("listening_started"))).toBeNull();
    expect(beforeSend(eventFor("$exception"))).not.toBeNull();
    syncTelemetryState(prefs, true);
    expect(beforeSend(eventFor("$exception"))).toBeNull();
  });

  it("identifies once per activation and drops pending context without an install ID", () => {
    syncTelemetryState(prefs, false);
    syncTelemetryState({ ...prefs, errorReportingEnabled: false }, false);
    expect(sdk.identify).toHaveBeenCalledTimes(1);
    expect(sdk.opt_in_capturing).toHaveBeenCalledTimes(1);
    syncTelemetryState({ ...prefs, installId: null }, false);
    expect(sdk.opt_out_capturing).toHaveBeenCalledTimes(1);
    sample(60);
    captureAnalyticsEvent("listening_finished", {
      mode: "narrator",
      batch: false,
    });
    expect(sdk.capture).not.toHaveBeenCalled();
  });

  it("excludes raw exception messages and user-defined error names", () => {
    syncTelemetryState(prefs, false);
    const error = new Error("private book");
    error.name = "private chapter";
    error.stack =
      "Error: private book\n at privateTitle (tauri://localhost/private:2:3)";
    captureFrontendException(error, "script_error");
    expect(JSON.stringify(sdk.capture.mock.calls)).not.toContain("private");
    expect(sdk.capture.mock.calls[0][1].sanitized_stack).toBe("<app>:2:3");
  });

  it("sends only release and diagnostic data with error-only consent and checks revocation again", () => {
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false);
    const config = sdk.init.mock.calls[0][1];
    expect(config.capture_exceptions).toBe(false);
    const error = new RangeError("private message");
    error.stack = "RangeError: private:123:456";
    captureFrontendException(error, "script_error");
    const [event, properties] = sdk.capture.mock.calls[0];
    const payload = () => ({
      event,
      properties: {
        ...properties,
        token: "mock",
        $session_id: "private",
        $current_url: "private",
        $exception_message: "private",
        $device_id: "private",
        arbitrary: "private",
      },
      $set: { title: "private" },
      $unset: ["private"],
    });
    const sent = config.before_send(payload());
    expect(sent).toMatchObject({
      event: "$exception",
      properties: {
        token: "mock",
        distinct_id: prefs.installId,
        $process_person_profile: false,
        route_template: "/project/:id",
        $app_namespace: "taletwill",
        $app_version: version,
        app_version: version,
        $exception_level: "error",
        $exception_list: [{ type: "RangeError", value: "script_error" }],
      },
    });
    expect(JSON.stringify(sent)).not.toMatch(/private|123:456/);
    syncTelemetryState({ ...prefs, errorReportingEnabled: false }, false);
    expect(config.before_send(payload())).toBeNull();
    const read = vi.fn();
    captureFrontendException(
      Object.defineProperty(error, "stack", { get: read }),
      "render_error",
    );
    expect(read).not.toHaveBeenCalled();
    expect(sdk.capture).toHaveBeenCalledTimes(1);
  });

  it("counts each submitted queue action once and preserves failures", async () => {
    syncTelemetryState(prefs, false);
    await trackQueueAction("pause", async () => {});
    const failure = new Error("private");
    await expect(
      trackQueueAction("pause", async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(
      sdk.capture.mock.calls.map(([name, properties]) => [
        name,
        properties.action,
        properties.outcome,
      ]),
    ).toEqual([
      ["listening_queue_action", "pause", undefined],
      ["listening_queue_result", "pause", "success"],
      ["listening_queue_action", "pause", undefined],
      ["listening_queue_result", "pause", "failed"],
    ]);
  });

  it("counts milestones once across chapter boundaries and discards time on opt out", () => {
    syncTelemetryState(prefs, false);
    sample(59);
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false);
    sample(90);
    syncTelemetryState(prefs, false);
    sample(30);
    expect(sdk.capture).not.toHaveBeenCalled();
    sample(30);
    sample(900);
    expect(sdk.capture.mock.calls).toEqual(
      [1, 5, 15].map((minutes) => [
        "listening_milestone",
        { minutes, source: "web_frontend" },
      ]),
    );
  });

  it("does not count stalls, seeks, or suspension and tolerates SDK failure", () => {
    syncTelemetryState(prefs, false);
    const source = {};
    sample(58);
    sampleListeningTime(source, 0, 0);
    sampleListeningTime(source, 300, 1000);
    sampleListeningTime(source, 300, 2000);
    sampleListeningTime(source, 330, 32000);
    sampleListeningTime(null, 0, 33000);
    sampleListeningTime(source, 331, 34000);
    expect(sdk.capture).not.toHaveBeenCalled();
    sdk.capture.mockImplementationOnce(() => {
      throw new Error("offline");
    });
    expect(() =>
      captureAnalyticsEvent("listening_started", {
        mode: "narrator",
        batch: false,
      }),
    ).not.toThrow();
  });
});
