// Use the real /listen entry and generated IPC wrappers. Only the native boundary
// is simulated. Script responses explicitly so the fixture never decides what
// action a button should send, or which clip a delayed result belongs to.
export const output = ["speakers", `USB Studio Monitor — ${"Headphones".repeat(7)}`];
export const missing = { Missing: { missing_bytes: 32000000 } };
export const mic = ["mic:default", "System default"];
export const usbMic = ["mic:usb", "USB Microphone"];

export function clip(id, overrides = {}) {
  const original = { audio: `${id}-original`, file_name: "take.wav", duration: 5 };
  return {
    id, revision: 1, source_kind: "system", original, isolated: null, selected: original, selected_isolated: false,
    stage: "ready", interrupted: false, limited: false, error: null, transcript: "",
    ...overrides,
  };
}

export const capture = { id: "take", waiting: true, ms: 2400, peak: 0.42, stopping: false };

export async function openListen(page, { locale = "zh", theme = "light", clips = [],
  sources = [usbMic, output, mic], dialogue = "Ready", capacity = 8 } = {}) {
  const host = {
    snapshot: { ticket: "batch", owner: "listen", sequence: 1, source: null, capture: null, capacity, clips, error: null },
    polls: 0, actions: [], calls: [], failures: [], sources, dialogue, offline: false,
    publish(patch) {
      this.snapshot = { ...this.snapshot, ...patch, sequence: this.snapshot.sequence + 1 };
      return this.snapshot;
    },
    // Never simulate automatic source changes or window resizing.
    replies: [],
    reply(kind, response) { this.replies.push({ kind, response }); },
  };
  page.on("pageerror", error => host.failures.push(error.message));
  function unexpected(message) {
    host.failures.push(message);
    return { error: "listen_invalid" };
  }
  await page.exposeFunction("listenInvoke", async (cmd, args) => {
    if (cmd === "listen_snapshot") {
      host.polls++;
      if (host.offline) return { error: "offline" };
      return { data: host.snapshot };
    }
    if (cmd === "frontend_log") return {};
    if (args?.ticket !== host.snapshot.ticket) return unexpected(`Invalid ticket for ${cmd}`);
    host.calls.push({ cmd, ...args });
    switch (cmd) {
      case "listen_sources": return { data: host.sources };
      case "listen_dialogue": return { data: {
        state: host.dialogue, source: "fixture/Bandit-v2", license: "MIT",
        size_bytes: 32000000, download_bytes: 32000000, fingerprint: "plan-1",
      } };
      case "listen_prepare":
        host.dialogue = { Downloading: { downloaded_bytes: 8000000, total_bytes: 32000000,
          current_file: null, bytes_per_second: null, remaining_seconds: null, stalled: false } };
        return { data: null };
      case "listen_cancel_prepare":
        host.dialogue = missing;
        return { data: null };
      case "listen_lease": return { data: null };
      case "listen_waveform": return { data: { duration: 5, peaks: [[0, 0.3, 0.1]] } };
      case "listen_control": {
        const { action } = args;
        if (!["start", "manual", "stop", "finish", "discard", "delete", "cancel", "retry"].includes(action.kind))
          return unexpected(`Unexpected recorder action ${action.kind}`);
        host.actions.push(action);
        const reply = host.replies.shift();
        if (reply?.kind !== action.kind) return unexpected(`Unexpected action ${JSON.stringify(action)}`);
        if (typeof reply.response === "string") return { error: reply.response };
        return { data: host.publish(reply.response) };
      }
      default: return unexpected(`Unexpected command ${cmd}`);
    }
  });
  await page.addInitScript(({ locale, theme }) => {
    localStorage.setItem("listen-theme", theme);
    localStorage.setItem("listen-locale", locale);
    window.isTauri = true;
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "listen" }, currentWebview: { label: "listen" } },
      convertFileSrc: audio => `${location.origin}/media/${audio}.wav`,
      async invoke(cmd, args) {
        const reply = await window.listenInvoke(cmd, args);
        if (reply.error) throw reply.error;
        return reply.data;
      },
    };
  }, { locale, theme });
  await page.goto("/listen");
  // The recorder is a dynamic entry, loaded after the document load event.
  await page.locator("main").waitFor({ timeout: 90000 });
  return host;
}

// Chromium decodes silent local PCM. No play() or playing event is faked.
function wav() {
  const rate = 8000;
  const bytes = Buffer.alloc(44 + rate * 5);
  bytes.write("RIFF");
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate, 28);
  bytes.writeUInt16LE(1, 32);
  bytes.writeUInt16LE(8, 34);
  bytes.write("data", 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  bytes.fill(128, 44);
  return bytes;
}

// Match the host's byte-range support so Chromium can seek before playing
// the second source. A plain 200 response makes the media unseekable.
export function serveWav(route) {
  const body = wav();
  const range = route.request().headers().range;
  const headers = { "Accept-Ranges": "bytes" };
  if (!range) return route.fulfill({ contentType: "audio/wav", headers, body });
  const [, offset, last] = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = Number(offset);
  const end = last ? Math.min(Number(last), body.length - 1) : body.length - 1;
  headers["Content-Range"] = `bytes ${start}-${end}/${body.length}`;
  return route.fulfill({ status: 206, contentType: "audio/wav", headers, body: body.subarray(start, end + 1) });
}
