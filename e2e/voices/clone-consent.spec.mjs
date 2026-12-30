import { test, expect } from "@playwright/test";

test("real browser transport never retries a failed clone event or exports a private route", async ({
  page,
  context,
}) => {
  const sent = [];
  const unexpected = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== "http://localhost:1437") {
      unexpected.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/src/lib/posthog-config.ts") {
      return route.fulfill({
        contentType: "text/javascript",
        body: `
        export function desktopPostHogConfig() {
          return { apiKey:"phc_offline_fixture", apiHost:location.origin + "/local-events" };
        }
        export function usDesktopProjectKey() { return null; }
        export const US_INGEST = location.origin + "/local-events";`,
      });
    }
    if (url.pathname.startsWith("/local-events/")) {
      if (request.method() === "POST")
        sent.push({
          path: url.pathname,
          body: request.postData(),
          referer: request.headers().referer,
        });
      return route.fulfill({ status: 503, body: "{}" });
    }
    return route.continue();
  });
  await page.goto("/__voice-name-form");
  await page.clock.install();
  await page.evaluate(async () => {
    const { syncTelemetryState, captureAnalyticsEvent, currentCloneEpoch } =
      await import("/src/lib/telemetry.ts");
    window.allowUsage = (analyticsEnabled, disabled = false) =>
      syncTelemetryState(
        {
          analyticsEnabled,
          errorReportingEnabled: true,
          installId: "fixture-install",
          prompted: true,
        },
        disabled,
      );
    window.sendSource = (source = "file") =>
      captureAnalyticsEvent("voice_clone_source_selected", {
        source_kind: source,
        entry: "setup",
      });
    history.replaceState(null, "", "/project/private/secret?token=private");
    window.allowUsage(false);
    window.sendSource("system");
    window.allowUsage(true, true);
    window.sendSource();
    window.allowUsage(true);
    if (currentCloneEpoch() == null)
      throw Error("Test analytics did not initialize");
  });
  await context.setOffline(true);
  await page.evaluate(() => window.sendSource("system"));
  await context.setOffline(false);
  expect(sent).toHaveLength(0);
  await page.evaluate(() => window.sendSource("system"));
  await expect.poll(() => sent.length).toBe(1);
  await page.evaluate(() => {
    window.allowUsage(false);
    window.sendSource("system");
    window.allowUsage(true);
  });
  await page.clock.runFor(65000);
  expect(unexpected).toEqual([]);
  expect(sent).toHaveLength(1);
  expect(sent[0].path).toBe("/local-events/i/v0/e/");
  expect(sent[0].referer).toBeUndefined();
  expect(sent[0].body).not.toContain("private");
  expect(JSON.parse(sent[0].body)).toMatchObject({
    event: "voice_clone_source_selected",
    distinct_id: "fixture-install",
    properties: {
      source_kind: "system",
      route_template: "/project/:id",
      clone_schema: 1,
    },
  });
});
