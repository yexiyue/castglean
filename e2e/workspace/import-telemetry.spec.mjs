import { expect, test } from "@playwright/test";
import { gunzipSync } from "node:zlib";

test.use({
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
});

test("reports each import failure once and sends confirmed listening with the same anonymous ID", async ({
  page,
}) => {
  const events = [];
  // Keep the real SDK and before_send. Only the test page points at the intercepted local receiver.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { value: false });
    Object.defineProperty(navigator, "userAgentData", {
      value: { platform: "macOS", mobile: false },
    });
  });
  await page.route("**/src/lib/posthog-config.ts*", async (route) => {
    await route.fulfill({
      contentType: "text/javascript",
      body: `export const US_INGEST = location.origin;
        export function desktopPostHogConfig() {
          return {apiKey: "phc_localtest", apiHost: location.origin + "/qa-ingest"};
        }
        export function usDesktopProjectKey() { return null; }`,
    });
  });
  await page.route("**/qa-ingest/**", async (route) => {
    const data = route.request().postDataBuffer();
    if (data) {
      let text = (data[0] === 31 ? gunzipSync(data) : data).toString();
      if (text.startsWith("data="))
        text = Buffer.from(
          new URLSearchParams(text).get("data"),
          "base64",
        ).toString();
      const body = JSON.parse(text);
      for (const row of body.batch ?? [body]) {
        if (/^(import_|listening_)/.test(row.event)) events.push(row);
      }
    }
    await route.fulfill({ json: { status: 1 } });
  });
  await page.goto("/import?fixture=desktop&onboardingCompleted=1");
  const choose = page.getByRole("button", {
    name: "选择 TXT 文件",
    exact: true,
  });
  await expect(choose).toBeVisible();
  await page.evaluate(() => {
    window.fixture.selectedFiles = [
      "secret-selection-a",
      "secret-selection-b",
    ].map((id) => ({
      id,
      filename: id + ".txt",
      bytes: 100,
      encoding: "utf-8",
      samples: ["private excerpt"],
    }));
    const invoke = window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke = async (command, ...args) => {
      if (command === window.injectFailure) {
        window.injectFailure = null;
        throw window.failureReason;
      }
      return invoke(command, ...args);
    };
  });
  await choose.click();
  await page.getByRole("radio", { name: "每文件一本书", exact: true }).click();
  const submit = page.getByRole("button", {
    name: "导入 2 个文件",
    exact: true,
  });
  const failures = () =>
    events
      .filter((e) => e.event === "import_failed")
      .map((e) => e.properties.stage);
  const stages = [];
  for (const [command, stage] of [
    ["local_project_create", null],
    ["local_project_create", "create"],
    ["local_project_import", "commit"],
    ["local_project_snapshot", "restore"],
  ]) {
    await page.evaluate(
      ([command, stage]) => {
        window.injectFailure = command;
        window.failureReason = stage ? "read_failed" : "cancelled";
      },
      [command, stage],
    );
    await submit.click();
    await page.waitForFunction(() => window.injectFailure === null, null, {
      timeout: 5000,
    });
    await expect(submit).toBeEnabled();
    if (stage) stages.push(stage);
    await expect.poll(failures).toEqual(stages);
  }
  await submit.click();
  await page.waitForURL((url) => url.pathname === "/", { timeout: 8000 });
  await expect
    .poll(() => events.filter((e) => e.event === "import_submitted"))
    .toHaveLength(5);
  expect(failures()).toEqual(["create", "commit", "restore"]);
  expect(events.filter((e) => e.event === "import_preview_ready")).toHaveLength(
    1,
  );
  // Exercise a real HTMLAudioElement with the local WAV fixture and a private title.
  await page.evaluate(async () => {
    const { mountPlayer } =
      await import("/tests/helpers/chapter-player-fixture.tsx");
    const player = mountPlayer(true);
    try {
      player.render({
        run: {
          projectId: "secret-book",
          chapterId: "secret-chapter",
          chapterTitle: "private excerpt",
          id: "secret-run",
          mode: "narrator",
          status: "succeeded",
        },
        arrangement: { revision: 0, pauses: [] },
        units: [
          {
            index: 0,
            status: "done",
            durationMs: 1200,
            mediaId: "secret-clip",
          },
        ],
      });
      await player.resumeBookmark(0, 0);
      const media = player.latestMedia();
      if (!media.ended)
        await new Promise((resolve, reject) => {
          media.addEventListener("ended", resolve, { once: true });
          media.addEventListener("error", reject, { once: true });
        });
    } finally {
      player.dispose();
    }
  });
  await expect
    .poll(() =>
      events
        .filter((e) => e.event.startsWith("listening_"))
        .map((e) => e.event),
    )
    .toEqual(["listening_started", "listening_finished"]);
  expect(JSON.stringify(events)).not.toMatch(
    /secret-|private excerpt|onboardingCompleted|\$session_entry/,
  );
  for (const row of events) {
    expect(row.properties).toMatchObject({
      distinct_id: "inst_fixture_0001",
      surface: "desktop",
      source: "web_frontend",
      channel: expect.stringMatching(/^(candidate|stable)$/),
      app_version: expect.any(String),
    });
  }
});
