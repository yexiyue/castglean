import { afterEach, expect, it, vi } from "vitest";
import { desktopPostHogConfig } from "./posthog-config";

vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("never enables test, debug, fixture or onboarding preview windows even with a configured key", () => {
  vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_offline_fixture");
  vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://invalid.test");
  vi.stubGlobal("window", { location: { search: "" } });
  expect(desktopPostHogConfig()).toBeNull();
  vi.stubEnv("MODE", "production");
  vi.stubEnv("DEV", true);
  expect(desktopPostHogConfig()).toBeNull();
  vi.stubEnv("DEV", false);
  vi.stubEnv("MODE", "test");
  expect(desktopPostHogConfig()).toBeNull();
  vi.stubEnv("MODE", "production");
  for (const search of ["?fixture=desktop", "?onboardingCompleted=true"]) {
    window.location.search = search;
    expect(desktopPostHogConfig()).toBeNull();
  }
  window.location.search = "";
  expect(desktopPostHogConfig()).toEqual({
    apiKey: "phc_offline_fixture",
    apiHost: "https://invalid.test",
  });
});

it("rejects personal credentials and insecure ingestion even in release builds", () => {
  vi.stubGlobal("window", { location: { search: "" } });
  vi.stubEnv("DEV", false);
  vi.stubEnv("MODE", "production");
  vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "");
  vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phx_private");
  expect(desktopPostHogConfig()).toBeNull();
  vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phc_public");
  expect(desktopPostHogConfig()?.apiHost).toBe("https://us.i.posthog.com");
  for (const host of [
    "invalid",
    "http://example.org",
    "https://user@example.org",
    "https://example.org/?token",
    "https://example.org/#test",
  ]) {
    vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", host);
    expect(desktopPostHogConfig()).toBeNull();
  }
});
