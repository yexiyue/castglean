import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopContext } from "./direct-transport";
import {
  _resetTelemetryRuntimeForTest,
  captureAnalyticsEvent,
  syncTelemetryState,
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
  internalInstall: false,
  prompted: true,
  installId: "inst_example",
};

describe("internal install marking on WebView events", () => {
  beforeEach(() => {
    vi.stubEnv("MODE", "production");
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_mock");
    vi.stubGlobal("window", {
      location: { search: "", pathname: "/" },
    });
  });
  afterEach(() => {
    _resetTelemetryRuntimeForTest();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("is off by default and tags the shared context when the host flags the install", () => {
    syncTelemetryState(prefs, false);
    expect(desktopContext().is_internal).toBe(false);

    syncTelemetryState(prefs, false, true);
    expect(desktopContext()).toMatchObject({
      is_internal: true,
      surface: "desktop",
      channel: expect.any(String),
      app_version: expect.any(String),
    });
  });

  it("reaches SDK events without touching identity or consent", () => {
    syncTelemetryState(prefs, false, true);
    const beforeSend = sdk.init.mock.calls[0][1].before_send;
    const event = beforeSend({
      event: "listening_started",
      properties: { source: "web_frontend" },
    });
    expect(event.properties.is_internal).toBe(true);
    expect(event.properties.source).toBe("web_frontend");
    expect(event.properties.distinct_id).toBe("inst_example");

    // Switching the marking off is not a consent change.
    syncTelemetryState(prefs, false, false);
    expect(sdk.identify).toHaveBeenCalledTimes(1);
    expect(sdk.opt_out_capturing).not.toHaveBeenCalled();
    expect(desktopContext().is_internal).toBe(false);
  });

  it("tags direct events at dispatch and honours withdrawal", () => {
    const send = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("fetch", send);
    syncTelemetryState(prefs, false, true);
    captureAnalyticsEvent("setup_skipped_all", { first_run: true });
    expect(JSON.parse(send.mock.calls[0][1].body).properties.is_internal).toBe(
      true,
    );
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false, true);
    captureAnalyticsEvent("setup_skipped_all", { first_run: true });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("marks the context but still needs consent before the SDK starts", () => {
    syncTelemetryState({ ...prefs, analyticsEnabled: false }, false, true);
    expect(desktopContext().is_internal).toBe(true);
    expect(sdk.init).not.toHaveBeenCalled();
    expect(sdk.capture).not.toHaveBeenCalled();
  });
});
