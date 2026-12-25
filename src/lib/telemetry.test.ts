import { describe, expect, it } from "vitest";
import {
  classifyEndpointType,
  sanitizeErrorStack,
  sanitizeRoutePath,
} from "@/lib/telemetry";

describe("telemetry privacy sanitization", () => {
  it("maps known static routes and redacts project IDs", () => {
    expect(sanitizeRoutePath("/")).toBe("/");
    expect(sanitizeRoutePath("/models/")).toBe("/models");
    expect(sanitizeRoutePath("/settings?section=general#top")).toBe("/settings");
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
