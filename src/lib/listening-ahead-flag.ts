import { z } from "zod";
import { US_INGEST, usDesktopProjectKey } from "./posthog-config";

const key = "desktop-pause-listening-ahead";
const pauseResponse = z.object({
  errorsWhileComputingFlags: z.literal(false).optional(),
  quotaLimited: z.array(z.string()).optional(),
  flags: z.object({
    [key]: z.object({
      key: z.literal(key).optional(),
      enabled: z.literal(true),
      variant: z.null().optional(),
      failed: z.literal(false).optional(),
    }),
  }),
});

async function evaluate(
  apiKey: string,
  installId: string,
  signal: AbortSignal,
) {
  const response = await fetch(`${US_INGEST}/flags?v=2`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "omit",
    referrerPolicy: "no-referrer",
    redirect: "error",
    cache: "no-store",
    signal,
    body: JSON.stringify({
      api_key: apiKey,
      distinct_id: installId,
      flag_keys_to_evaluate: [key],
      geoip_disable: true,
    }),
  });
  if (!response.ok) return false;
  const result = pauseResponse.safeParse(await response.json());
  return result.success && !result.data.quotaLimited?.includes("feature_flags");
}

type Consent = {
  loading: boolean;
  telemetryDisabled: boolean;
  telemetrySaving: boolean;
  telemetry: { analyticsEnabled: boolean; installId: string | null };
};

// One evaluation per authorized installation in the desktop playback session.
export function createListeningAheadFlag(onChange: (paused: boolean) => void) {
  let active: { id: string; controller: AbortController } | undefined;
  let paused = false;

  function reset() {
    active?.controller.abort();
    active = undefined;
    if (paused) {
      paused = false;
      onChange(false);
    }
  }

  function sync({
    loading,
    telemetryDisabled,
    telemetrySaving,
    telemetry,
  }: Consent) {
    const id =
      !loading &&
      telemetryDisabled === false &&
      telemetry.analyticsEnabled === true
        ? telemetry.installId
        : null;
    if (id && id === active?.id) return;
    reset();
    // Preference writes are optimistic. Revoke immediately, but wait for a saved grant.
    if (
      telemetrySaving ||
      typeof id !== "string" ||
      !/^inst_[a-f0-9]{32}$/.test(id)
    )
      return;
    const apiKey = usDesktopProjectKey();
    if (!apiKey) return;

    const controller = new AbortController();
    active = { id, controller };
    const timeout = setTimeout(() => controller.abort(), 3000);
    void evaluate(apiKey, id, controller.signal)
      .then((enabled) => {
        if (!enabled || controller.signal.aborted) return;
        paused = true;
        onChange(true);
      })
      .catch(() => {
        // Offline, invalid and aborted responses leave local behavior intact.
      })
      .finally(() => clearTimeout(timeout));
  }

  return { sync, reset, paused: () => paused };
}
