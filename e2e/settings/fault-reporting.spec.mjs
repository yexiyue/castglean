import { expect, test } from "@playwright/test";

test("browser failures cross the desktop bridge once, without error or project text", async ({ page }) => {
  const external = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === "http://localhost:1437") return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.goto("/__voice-name-form");
  const reports = await page.evaluate(async () => {
    const { setupFrontendLogging, reportFrontendFault } = await import("/src/lib/frontend-log.ts");
    const { commands, events } = await import("/src/lib/bindings.ts");
    const reports = [];
    history.replaceState({}, "", "/project/private-book?token=private");
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (name, args) => {
        if (name === "frontend_log") {
          reports.push(args.fault);
          throw new Error("private transport error");
        }
        if (name === "local_project_delete") throw "write_failed";
        if (name === "local_source_select") throw "cancelled";
        throw new Error("private event subscription");
      },
    };
    setupFrontendLogging();
    setupFrontendLogging();
    const render = new TypeError("private chapter");
    reportFrontendFault("render_error", render);
    window.dispatchEvent(new ErrorEvent("error", { error: render }));
    await commands.localProjectDelete("private").catch(() => {});
    await events.chapterAudioUpdate.listen(() => {}).catch(() => {});
    const rejected = new Promise((resolve) => {
      const pending = new Set(["private uncaught rejection", "cancelled", "write_failed"]);
      window.addEventListener("unhandledrejection", (event) => {
        event.preventDefault();
        pending.delete(event.reason);
        if (!pending.size) resolve();
      });
    });
    void commands.localSourceSelect();
    void (async () => commands.localProjectDelete("private"))();
    void Promise.reject("private uncaught rejection");
    await rejected;
    return reports;
  });
  expect(external).toEqual([]);
  expect(JSON.stringify(reports)).not.toContain("private");
  expect(reports).toEqual([
    expect.objectContaining({ kind: "webview", category: "render_error", route: "/project/:id", error_type: "TypeError" }),
    { kind: "ipc", command: "local_project_delete", reason: "storage" },
    { kind: "ipc", command: "chapter-audio-update", reason: "transport" },
    { kind: "ipc", command: "local_project_delete", reason: "storage" },
    expect.objectContaining({ kind: "webview", category: "unhandled_rejection" }),
  ]);
});
