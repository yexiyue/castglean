import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetTelemetryRuntimeForTest,
  captureAnalyticsEvent,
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
  internalInstall: false,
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
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_mock");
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
    expect(beforeSend(eventFor("$exception"))).toBeNull();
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

  it("leaves diagnostics to the host even when analytics are disabled", () => {
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false);
    expect(sdk.init).not.toHaveBeenCalled();
    syncTelemetryState(prefs, false);
    const config = sdk.init.mock.calls[0][1];
    expect(config.capture_exceptions).toBe(false);
    expect(
      config.before_send({
        event: "$exception",
        properties: { source: "web_frontend" },
      }),
    ).toBeNull();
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
