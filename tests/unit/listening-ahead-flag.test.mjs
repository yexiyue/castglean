import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { commands } from "../../src/lib/bindings";
import { prepareAhead, preparedSuccessor } from "../../src/lib/listening-ahead";
import { createListeningAheadFlag } from "../../src/lib/listening-ahead-flag";
import { startListeningRange } from "../../src/lib/listening-batch-start";

const desktop = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original()),
  isTauri: desktop,
}));

const key = "desktop-pause-listening-ahead";
const installId = "inst_0123456789ab4def8123456789abcdef";
const consent = {
  telemetry: {
    analyticsEnabled: true,
    errorReportingEnabled: false,
    installId,
  },
  telemetryDisabled: false,
  telemetrySaving: false,
  loading: false,
};
const revoked = {
  ...consent,
  telemetry: {
    analyticsEnabled: false,
    errorReportingEnabled: true,
    installId,
  },
};
const pause = {
  flags: { [key]: { key, enabled: true } },
  errorsWhileComputingFlags: false,
};
const request = vi.fn();
const change = vi.fn();
let flag;

beforeEach(() => {
  vi.useFakeTimers();
  desktop.mockReturnValue(true);
  vi.stubEnv("MODE", "production");
  vi.stubEnv("DEV", false);
  vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_example");
  vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://us.i.posthog.com/");
  vi.stubGlobal("window", {
    location: { search: "", pathname: "/project/private" },
  });
  vi.stubGlobal("fetch", request);
  flag = createListeningAheadFlag(change);
});

afterEach(() => {
  flag.reset();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("requires saved analytics consent, an anonymous host installation and a US desktop release", () => {
  flag.sync(revoked);
  flag.sync({ ...consent, loading: true });
  flag.sync({ ...consent, telemetrySaving: true });
  flag.sync({ ...consent, telemetryDisabled: true });
  for (const id of [
    null,
    "",
    " ",
    "a@example.org",
    "inst_/private",
    "inst_123",
  ]) {
    flag.sync({
      ...consent,
      telemetry: { ...consent.telemetry, installId: id },
    });
  }
  desktop.mockReturnValue(false);
  flag.sync(consent);
  desktop.mockReturnValue(true);
  vi.stubEnv("DEV", true);
  flag.sync(consent);
  vi.stubEnv("DEV", false);
  vi.stubEnv("MODE", "test");
  flag.sync(consent);
  vi.stubEnv("MODE", "production");
  window.location.search = "?fixture=book";
  flag.sync(consent);
  window.location.search = "";
  for (const token of ["", "phx_invalid", "phc_invalid/path"]) {
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", token);
    flag.sync(consent);
  }
  vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_example");
  vi.stubEnv(
    "VITE_PUBLIC_POSTHOG_HOST",
    "https://us.i.posthog.com.example.org",
  );
  flag.sync(consent);
  expect(request).not.toHaveBeenCalled();
  expect(flag.paused()).toBe(false);
});

it("evaluates only the allowlisted key once and forgets a pause immediately on opt-out", async () => {
  request.mockResolvedValue(Response.json(pause));
  flag.sync(consent);
  expect(flag.paused()).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  flag.sync({ ...consent, telemetrySaving: true });
  flag.sync(consent);
  expect(request).toHaveBeenCalledTimes(1);
  const [url, init] = request.mock.calls[0];
  expect(url).toBe("https://us.i.posthog.com/flags?v=2");
  expect(init).toEqual({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal: expect.any(AbortSignal),
    body: expect.any(String),
  });
  expect(JSON.parse(init.body)).toEqual({
    api_key: "phc_example",
    distinct_id: installId,
    flag_keys_to_evaluate: [key],
    geoip_disable: true,
  });
  expect(flag.paused()).toBe(true);
  flag.sync({ ...revoked, telemetrySaving: true });
  expect(flag.paused()).toBe(false);
  expect(change.mock.calls).toEqual([[true], [false]]);
});

it.each([
  {},
  { flags: { other: { enabled: true } } },
  { flags: { [key]: { enabled: false } } },
  { flags: { [key]: { enabled: "true" } } },
  { flags: { [key]: { enabled: true, variant: "control" } } },
  { flags: { [key]: { enabled: true, failed: true } } },
  { ...pause, errorsWhileComputingFlags: true },
  { ...pause, quotaLimited: ["feature_flags"] },
])(
  "keeps local behavior for missing, non-boolean or failed flags %j",
  async (body) => {
    request.mockResolvedValue(Response.json(body));
    flag.sync(consent);
    await vi.advanceTimersByTimeAsync(0);
    expect(flag.paused()).toBe(false);
    expect(change).not.toHaveBeenCalled();
  },
);

it("ignores offline, malformed and HTTP error responses", async () => {
  request
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Response("invalid"))
    .mockResolvedValueOnce(Response.json(pause, { status: 503 }));
  for (let i = 0; i < 3; i++) {
    flag.sync(consent);
    await vi.advanceTimersByTimeAsync(0);
    flag.reset();
  }
  expect(request).toHaveBeenCalledTimes(3);
  expect(change).not.toHaveBeenCalled();
});

it.each(["revoked", "disabled", "timeout", "unmounted", "replaced"])(
  "ignores late results after %s",
  async (reason) => {
    let finish;
    request.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    flag.sync(consent);
    const signal = request.mock.calls[0][1].signal;
    if (reason === "timeout") await vi.advanceTimersByTimeAsync(3000);
    if (reason === "revoked") flag.sync(revoked);
    if (reason === "disabled")
      flag.sync({ ...consent, telemetryDisabled: true });
    if (reason === "unmounted") flag.reset();
    if (reason === "replaced") {
      request.mockResolvedValueOnce(Response.json({}));
      flag.sync({
        ...consent,
        telemetry: {
          ...consent.telemetry,
          installId: installId.replace("0123", "abcd"),
        },
      });
    }
    expect(signal.aborted).toBe(true);
    finish(Response.json(pause));
    await vi.advanceTimersByTimeAsync(0);
    expect(change).not.toHaveBeenCalled();
    expect(flag.paused()).toBe(false);
  },
);

it("blocks pending and new auto-preparation without disturbing queued playback or manual production", async () => {
  const projectId = "book";
  const mode = "narrator";
  const batch = {
    projectId,
    id: "queue",
    mode,
    status: "running",
    chapters: [{ chapterId: "2" }],
  };
  let finish;
  const read = vi
    .spyOn(commands, "listeningAhead")
    .mockResolvedValue(2)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  vi.spyOn(commands, "localProjectSnapshot").mockResolvedValue({
    id: projectId,
    chapters: [{ id: "1" }, { id: "2" }, { id: "3" }],
  });
  vi.spyOn(commands, "listeningLibrary").mockResolvedValue({
    ahead: 2,
    playable: [],
  });
  vi.spyOn(commands, "bookAudioSettings").mockResolvedValue({
    preferences: { mode, playback: "continuous" },
  });
  vi.spyOn(commands, "listeningBatchStatus").mockResolvedValue(batch);
  const edit = vi
    .spyOn(commands, "listeningBatchEdit")
    .mockResolvedValue(batch);
  const start = vi
    .spyOn(commands, "listeningBatchStart")
    .mockImplementation(async (input) => ({
      ...batch,
      id: input.requestId,
      total: 1,
    }));
  const automatic = () =>
    prepareAhead(projectId, "1", mode, () => !flag.paused());
  request.mockResolvedValue(Response.json(pause));
  flag.sync(consent);
  const pending = automatic();
  await vi.advanceTimersByTimeAsync(0);
  finish(2);
  await pending;
  await automatic();
  expect(read).toHaveBeenCalledTimes(1);
  expect(edit).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
  expect(await preparedSuccessor(projectId, "1", mode)).toEqual({
    batchId: "queue",
    chapterId: "2",
    index: 0,
  });
  await startListeningRange({
    projectId,
    firstChapterId: "2",
    target: { kind: "prepare_range", count: 1 },
  });
  expect(start).toHaveBeenCalledTimes(1);
  flag.sync(revoked);
  await automatic();
  expect(edit).toHaveBeenCalledWith(projectId, "queue", {
    kind: "append",
    chapterId: "3",
    count: 1,
  });
});
