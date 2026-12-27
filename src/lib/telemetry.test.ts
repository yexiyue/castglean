import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyEndpointType, sanitizeRoutePath } from "@/lib/telemetry";
import {
  frontendExceptionProperties,
  sanitizeErrorStack,
} from "@/lib/telemetry-exception";

describe("telemetry privacy sanitization", () => {
  it("maps known static routes and redacts project IDs", () => {
    expect(sanitizeRoutePath("/")).toBe("/");
    expect(sanitizeRoutePath("/models/")).toBe("/models");
    expect(sanitizeRoutePath("/settings?section=general#top")).toBe(
      "/settings",
    );
    expect(sanitizeRoutePath("/voices/new")).toBe("/voices/new");
    expect(sanitizeRoutePath("/project/my-secret-novel-123")).toBe(
      "/project/:id",
    );
    expect(sanitizeRoutePath("/project/my-secret-novel-123/chapter/9")).toBe(
      "/project/:id",
    );
    expect(sanitizeRoutePath("/unexpected/private/path")).toBe("/other");
  });

  it("strips local filesystem paths and app URLs from error stacks", () => {
    const raw = [
      "TypeError: Cannot read properties of undefined",
      "    at render (tauri://localhost/assets/index-abc.js:10:20)",
      "    at load (/Users/alice/Novels/secret.txt:1:1)",
      "    at open (C:\\Users\\alice\\secret.txt:2:3)",
    ].join("\n");

    const sanitized = sanitizeErrorStack(raw);
    expect(sanitized).not.toContain("alice");
    expect(sanitized).not.toContain("secret.txt");
    expect(sanitized).not.toContain("tauri://");
    expect(sanitized).toContain("<app>");
    expect(sanitized).toContain("<path>");
  });

  it("classifies HF endpoints without leaking custom hosts", () => {
    expect(classifyEndpointType(null)).toBe("official");
    expect(classifyEndpointType("")).toBe("official");
    expect(classifyEndpointType("https://huggingface.co")).toBe("official");
    expect(classifyEndpointType("https://hf-mirror.com")).toBe("mirror");
    expect(classifyEndpointType("https://corp.internal/hf")).toBe("custom");
  });
});

describe("PostHog source map frames", () => {
  const index = "5704949d-e0d0-54ab-9629-d20f2bdc90e4";
  const lazy = "0197e6db-9a73-7b91-9e80-4e1b7158db5c";

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("matches WKWebView injection stacks and picks up lazy chunks in SDK order", () => {
    const url = "tauri://localhost/assets/index-Di1Pjebo.js";
    const other = "tauri://localhost/assets/voices.new-CWncrhDR.js";
    const chunks: Record<string, string> = {
      [`@${url}:1:125\nglobal code@${url}:1:290`]: index,
    };
    vi.stubGlobal("_posthogChunkIds", chunks);
    const error = new TypeError("private book");
    error.stack = `privateTitle@${other}:2:345\n@${url}:5:67`;
    const capture = () => frontendExceptionProperties(error, "render_error");
    expect(capture().$exception_list[0].stacktrace?.frames).toHaveLength(1);
    chunks[`@${other}:1:125\n@${url}:8:12`] = lazy;
    const result = capture();
    expect(JSON.stringify(result)).not.toMatch(/private|tauri:|assets\//);
    expect(result.$exception_list).toEqual([
      {
        type: "TypeError",
        value: "render_error",
        mechanism: { handled: true, type: "render_error" },
        stacktrace: {
          type: "raw",
          frames: [
            {
              platform: "web:javascript",
              in_app: true,
              filename: "index-Di1Pjebo.js",
              lineno: 5,
              colno: 67,
              chunk_id: index,
            },
            {
              platform: "web:javascript",
              in_app: true,
              filename: "voices.new-CWncrhDR.js",
              lineno: 2,
              colno: 345,
              chunk_id: lazy,
            },
          ],
        },
      },
    ]);
  });

  it("limits WebView2 frames to the nearest eight, rejecting unregistered or foreign URLs", () => {
    const url = "http://tauri.localhost/assets/index-Di1Pjebo.js";
    const remote = "https://private.example/assets/index-Di1Pjebo.js";
    vi.stubGlobal("_posthogChunkIds", {
      [`Error\n    at ${url}:1:125`]: index,
      [`Error\n    at ${remote}:1:125`]: lazy,
      [`Error\n    at ${url}x.js:1:125`]: "private",
    });
    const error = new Error("private");
    error.stack = [
      "Error: private:123:45",
      `    at private (${remote}:1:3)`,
      `    at ${url}?key=private:1:4`,
      `    at ${url}x.js:1:5`,
      "    at file:///Users/private/book.js:1:6",
      ...Array.from(
        { length: 10 },
        (_, i) => `    at private (${url}:3:${i + 10})`,
      ),
    ].join("\n");
    const report = frontendExceptionProperties(error, "script_error");
    expect(JSON.stringify(report)).not.toMatch(/private|123:45|tauri|file:/);
    const frames = report.$exception_list[0].stacktrace?.frames;
    expect(frames?.map((f) => f.colno)).toEqual([
      17, 16, 15, 14, 13, 12, 11, 10,
    ]);
    expect(frames?.every((f) => f.chunk_id === index)).toBe(true);
  });

  it("falls back to a fixed category when stack access throws or a rejection is plain text", () => {
    const error = Object.defineProperty(new Error(), "stack", {
      get() {
        throw new Error("private");
      },
    });
    for (const reason of [error, "private"]) {
      const report = frontendExceptionProperties(reason, "unhandled_rejection");
      expect(report.$exception_list[0]).toEqual({
        type: "Error",
        value: "unhandled_rejection",
        mechanism: { handled: false, type: "unhandled_rejection" },
      });
    }
  });
});
