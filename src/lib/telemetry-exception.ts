import { name, version } from "../../package.json";

export type FrontendExceptionCategory =
  | "script_error"
  | "unhandled_rejection"
  | "render_error";

const chunkId = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
// WebView2 (V8) and WKWebView (JavaScriptCore). Never use an arbitrary URL,
// source path, function name or message as a frame property.
const bundleFrame =
  /^(?:\s*at (?:[^()]*\()?|[^@]*@)((?:tauri:\/\/localhost|https?:\/\/tauri\.localhost)\/assets\/([\w.-]{1,128}\.js)):(\d{1,9}):(\d{1,9})\)?\s*$/;

function injectedChunks() {
  // hog indexes IDs by the stack captured when each bundle first executes.
  // Read on demand because lazy chunks can load after telemetry initialization.
  const { _posthogChunkIds } = globalThis as typeof globalThis & {
    _posthogChunkIds?: Record<string, unknown>;
  };
  const chunks = new Map<string, string>();
  for (const [stack, id] of Object.entries(_posthogChunkIds ?? {})) {
    if (typeof id !== "string" || !chunkId.test(id)) continue;
    for (const line of stack.split("\n", 8)) {
      const match = bundleFrame.exec(line);
      if (!match) continue;
      chunks.set(match[1], id);
      break;
    }
  }
  return chunks;
}

function mappedFrames(stack: string) {
  const chunks = injectedChunks();
  const frames = [];
  for (const line of stack.split("\n", 64)) {
    const match = bundleFrame.exec(line);
    if (!match) continue;
    const [, url, filename, lineno, colno] = match;
    const id = chunks.get(url);
    if (!id) continue;
    frames.push({
      platform: "web:javascript",
      in_app: true,
      filename,
      chunk_id: id,
      lineno: Number(lineno),
      colno: Number(colno),
    });
    if (frames.length === 8) break;
  }
  // PostHog expects the throwing frame last.
  return frames.reverse();
}

export function sanitizeErrorStack(rawStack: string | undefined): string {
  if (!rawStack) return "";
  return rawStack
    .split("\n", 64)
    .flatMap((line) => {
      if (!/^\s*at |^[^@]*@(?:https?|tauri):\/\//.test(line)) return [];
      const location = /:(\d{1,9}:\d{1,9})\)?\s*$/.exec(line);
      if (!location) return [];
      const origin = /(?:https?|tauri|asset|file):\/\//i.test(line)
        ? "<app>"
        : "<path>";
      return [`${origin}:${location[1]}`];
    })
    .slice(0, 8)
    .join("\n");
}

export function frontendExceptionProperties(
  error: unknown,
  category: FrontendExceptionCategory,
) {
  let type = "Error";
  let stack = "";
  try {
    if (error instanceof Error) {
      const candidate = error.name;
      if (
        typeof candidate === "string" &&
        /^(Type|Range|Syntax|Reference|URI|Eval|Aggregate)?Error$/.test(
          candidate,
        )
      ) {
        type = candidate;
      }
      const raw = error.stack;
      if (typeof raw === "string") stack = raw.slice(0, 32768);
    }
  } catch {
    // Rejected values can be proxies or have throwing accessors.
  }
  const frames = stack ? mappedFrames(stack) : [];
  return {
    // Manual capture bypasses the SDK's captureException release enrichment.
    $app_namespace: name,
    $app_version: version,
    $exception_level: "error",
    $exception_list: [
      {
        type,
        value: category,
        mechanism: { handled: category === "render_error", type: category },
        ...(frames.length > 0 && { stacktrace: { type: "raw", frames } }),
      },
    ],
    category,
    error_type: type,
    sanitized_stack: frames.length
      ? undefined
      : sanitizeErrorStack(stack) || undefined,
  };
}
