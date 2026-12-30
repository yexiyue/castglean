import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observeDesktopPlatform } from "./direct-transport";
import {
  _resetTelemetryRuntimeForTest,
  captureAnalyticsEvent,
  syncTelemetryState,
} from "./telemetry";

const sdk = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  capture: vi.fn(),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: sdk }));
vi.mock("./posthog-config", () => ({
  desktopPostHogConfig: () => ({
    apiKey: "fixture",
    apiHost: "https://invalid.test",
  }),
}));
const transport = vi.fn<typeof fetch>();
const send = () =>
  captureAnalyticsEvent("voice_clone_source_selected", {
    source_kind: "file",
    entry: "setup",
  });
function prefs(analyticsEnabled: boolean, disabled = false) {
  syncTelemetryState(
    {
      analyticsEnabled,
      errorReportingEnabled: true,
      prompted: true,
      internalInstall: false,
      installId: "anonymous",
    },
    disabled,
  );
}
describe("clone event consent", () => {
  beforeEach(() => {
    _resetTelemetryRuntimeForTest();
    vi.clearAllMocks();
    transport.mockReset().mockResolvedValue(new Response());
    vi.stubGlobal("fetch", transport);
    vi.stubGlobal("window", { location: { pathname: "/voices/clone" } });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    _resetTelemetryRuntimeForTest();
  });
  it("timestamps activation at the device and drops extra data or revoked events", () => {
    prefs(false);
    captureAnalyticsEvent("setup_skipped_all", { first_run: true });
    prefs(true);
    captureAnalyticsEvent("import_submitted", {
      multiple: false,
      append: false,
      filename: "private",
    } as never);
    expect(transport).not.toHaveBeenCalled();
    vi.useFakeTimers();
    const now = new Date("2026-12-28T03:16:08.910Z");
    vi.setSystemTime(now);
    captureAnalyticsEvent("import_submitted", {
      multiple: false,
      append: false,
    });
    captureAnalyticsEvent("setup_skipped_all", { first_run: false });
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(transport).toHaveBeenCalledTimes(2);
    const sent = transport.mock.calls.map(([, options]) =>
      JSON.parse(String(options?.body)),
    );
    expect(sent[0]).toMatchObject({
      timestamp: now.toISOString(),
      distinct_id: "anonymous",
    });
    expect(sent[0]).not.toHaveProperty("sent_at");
    expect(sent[1].properties.first_run).toBe(false);
    prefs(false);
    for (const [, options] of transport.mock.calls)
      expect(options?.signal?.aborted).toBe(true);
  });
  it("drops offline system captures and aborts transmission on revocation", () => {
    const select = () =>
      captureAnalyticsEvent("voice_clone_source_selected", {
        entry: "library",
        source_kind: "system",
      });
    prefs(false);
    select();
    prefs(true);
    vi.stubGlobal("navigator", { onLine: false });
    select();
    vi.stubGlobal("navigator", { onLine: true });
    select();
    prefs(false);
    select();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
  });
  it("never buffers a disabled, offline or error-only interaction", () => {
    observeDesktopPlatform("macos");
    observeDesktopPlatform("private-device" as never);
    prefs(false);
    send();
    prefs(true, true);
    send();
    prefs(true);
    vi.stubGlobal("navigator", { onLine: false });
    send();
    vi.stubGlobal("navigator", { onLine: true });
    expect(transport).not.toHaveBeenCalled();
    send();
    expect(transport).toHaveBeenCalledTimes(1);
    expect(sdk.capture).not.toHaveBeenCalled();
    expect(sdk.init.mock.calls[0][1]).toMatchObject({
      autocapture: false,
      disable_session_recording: true,
      request_batching: false,
    });
    const [url, options] = transport.mock.calls[0];
    expect(url).toBe("https://invalid.test/i/v0/e/");
    expect(options).toMatchObject({
      method: "POST",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    const actual = JSON.parse(String(options?.body));
    expect(actual).toEqual({
      event: "voice_clone_source_selected",
      distinct_id: "anonymous",
      api_key: "fixture",
      timestamp: expect.any(String),
      properties: {
        source_kind: "file",
        entry: "setup",
        analytics_schema: 2,
        clone_schema: 1,
        source: "web_frontend",
        surface: "desktop",
        app_version: expect.any(String),
        channel: expect.stringMatching(/^(stable|candidate)$/),
        is_internal: false,
        os: "macos",
        route_template: "/voices/clone",
        $process_person_profile: false,
      },
    });
    const filterOutbound = sdk.init.mock.calls[0][1].before_send;
    expect(
      filterOutbound({
        ...actual,
        properties: {
          ...actual.properties,
          distinct_id: "anonymous",
          name: "private",
        },
      }),
    ).toBeNull();
    prefs(false);
    send();
    prefs(true);
    expect(transport).toHaveBeenCalledTimes(1);
  });
  it("drops malformed input and never sends private route values", () => {
    prefs(true);
    window.location.pathname = "/project/private/chapter/private";
    for (const extra of [
      { name: "private" },
      { source_kind: "private" },
      { reason: "private" },
      { entry: "private" },
    ]) {
      captureAnalyticsEvent("voice_clone_source_selected", {
        source_kind: "mic",
        entry: "project",
        ...extra,
      } as never);
    }
    expect(transport).not.toHaveBeenCalled();
    send();
    const body = String(transport.mock.calls[0][1]?.body);
    expect(body).not.toContain("private");
    expect(JSON.parse(body).properties.route_template).toBe("/project/:id");
  });
  it("aborts pending sends on withdrawal even with errors enabled and never retries network failures", async () => {
    vi.useFakeTimers();
    prefs(true);
    transport
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockImplementationOnce(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(Error("aborted")),
            );
          }),
      );
    send();
    send();
    send();
    const signal = transport.mock.calls[2][1]?.signal;
    expect(signal?.aborted).toBe(false);
    prefs(false);
    expect(signal?.aborted).toBe(true);
    prefs(true);
    await vi.advanceTimersByTimeAsync(120000);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(sdk.capture).not.toHaveBeenCalled();
  });
  it("caps pending requests and gives up after five seconds", async () => {
    vi.useFakeTimers();
    prefs(true);
    transport.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(Error("aborted")),
          );
        }),
    );
    for (let i = 0; i < 40; i++) send();
    expect(transport).toHaveBeenCalledTimes(32);
    await vi.advanceTimersByTimeAsync(5000);
    expect(
      transport.mock.calls.every(([, init]) => init?.signal?.aborted),
    ).toBe(true);
    send();
    expect(transport).toHaveBeenCalledTimes(33);
  });
  it("never accepts a second copy of host receipts or playback identifiers from the SDK", () => {
    prefs(true);
    const filter = sdk.init.mock.calls[0][1].before_send;
    for (const event of [
      "voice_created",
      "voice_clone_applied",
      "voice_clone_synthesis_completed",
      "voice_clone_attribution_checked",
      "voice_clone_listening_started",
      "voice_clone_listening_milestone",
      "voice_clone_reused",
    ]) {
      expect(
        filter({
          event,
          properties: {
            source: "web_frontend",
            distinct_id: "anonymous",
            clone_schema: 1,
            entry: "project",
            target: "narrator",
            route_confirmed: true,
            first_in_cohort: true,
            scope: "any",
            runId: "private",
            mediaId: "private",
            startMs: 1,
          },
        }),
      ).toBeNull();
    }
  });
  it("isolates synchronous transport failures", () => {
    prefs(true);
    transport.mockImplementationOnce(() => {
      throw Error("offline");
    });
    expect(send).not.toThrow();
  });
});
