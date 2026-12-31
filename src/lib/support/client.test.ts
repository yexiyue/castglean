import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usDesktopProjectKey } from "@/lib/posthog-config";
import { createSupportClient } from "./client";
import { maxImageBytes, prepareImages, UploadError } from "./images";
import { mergeMessages } from "./model";
import { forgetSession, readSession, startSession } from "./session";

const cache = vi.hoisted(() => ({
  supportCacheGeneration: vi.fn(async () => 7),
  saveSupportImage: vi.fn(),
  loadSupportImage: vi.fn(),
  clearSupportSession: vi.fn(),
}));
vi.mock("@/lib/bindings", () => ({ commands: cache }));
const desktop = vi.hoisted(() => vi.fn(() => true));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: desktop }));
const project = "phc_example";
const id = "01a20000-abcd-0000-2345-6789abcdef01";
const created_at = "2026-12-26T12:00:00.123456+00:00";
const signal = new AbortController().signal;
const request = vi.fn();
const config = {
  conversations: {
    enabled: true,
    token: "public-widget",
    widgetEnabled: false,
  },
};
function reply(data: unknown) {
  request.mockResolvedValueOnce(Response.json(data));
}
function client() {
  reply(config);
  return createSupportClient(project, startSession(project));
}

describe("anonymous support", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => storage.get(k),
      setItem: (k: string, v: string) => storage.set(k, v),
      removeItem: (k: string) => storage.delete(k),
    });
    vi.stubGlobal("fetch", request);
    vi.stubGlobal(
      "FileReader",
      class {
        onload?: () => void;
        result = "";
        async readAsDataURL(file: File) {
          this.result = `data:image/png;base64,${btoa(await file.text())}`;
          this.onload?.();
        }
      },
    );
    vi.stubGlobal("window", {
      location: { search: "", href: "tauri://localhost/project/private" },
    });
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", project);
    vi.stubEnv("VITE_PUBLIC_POSTHOG_HOST", "https://us.i.posthog.com");
    vi.stubEnv("DEV", false);
    vi.stubEnv("MODE", "production");
  });
  afterEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("only enables official desktop releases", () => {
    expect(usDesktopProjectKey()).toBe(project);
    desktop.mockReturnValueOnce(false);
    expect(usDesktopProjectKey()).toBeNull();
    vi.stubEnv("DEV", true);
    expect(usDesktopProjectKey()).toBeNull();
    vi.stubEnv("DEV", false);
    window.location.search = "?fixture=desktop";
    expect(usDesktopProjectKey()).toBeNull();
    window.location.search = "";
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", "phx_invalid");
    expect(usDesktopProjectKey()).toBeNull();
    vi.stubEnv("VITE_PUBLIC_POSTHOG_KEY", project);
    vi.stubEnv(
      "VITE_PUBLIC_POSTHOG_HOST",
      "https://us.i.posthog.com.example.org",
    );
    expect(usDesktopProjectKey()).toBeNull();
  });
  it("separates project, anonymous identity and ticket credential", () => {
    expect(readSession(project)).toBeNull();
    const saved = startSession(project);
    expect(saved.widget).not.toBe(saved.contact);
    expect(readSession(project)).toEqual(saved);
    expect(readSession("other")).toBeNull();
    forgetSession(project);
    expect(readSession(project)).toBeNull();
    expect(startSession(project).widget).not.toBe(saved.widget);
    expect(request).not.toHaveBeenCalled();
  });
  it("only sends the customer's own text and the widget fields", async () => {
    const api = client();
    reply({ ticket_id: id, message_id: "a", created_at });
    const receipt = await api.send(null, "  hello  ", signal);
    expect(receipt.ticketId).toBe(id);
    expect(cache.supportCacheGeneration).not.toHaveBeenCalled();
    const [url, init] = request.mock.calls[1];
    expect(url).toBe(
      "https://us.i.posthog.com/api/conversations/v1/widget/message",
    );
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      referrerPolicy: "no-referrer",
      redirect: "error",
      cache: "no-store",
    });
    expect(init.headers.get("X-Conversations-Token")).toBe("public-widget");
    const session = readSession(project);
    expect(JSON.parse(init.body)).toEqual({
      widget_session_id: session?.widget,
      distinct_id: session?.contact,
      ticket_id: null,
      message: "hello",
      traits: { name: null, email: null },
    });
    expect(JSON.stringify(session)).not.toContain("hello");
  });
  it("binds uploads to the same anonymous session and sends only IDs", async () => {
    const api = client();
    const file = new File(["png"], "private-book.png", { type: "image/png" });
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of ids) reply({ id });
    reply({ ticket_id: id, message_id: "1", created_at });
    const result = await api.send(id, "", signal, [file, file]);
    expect(result.sent.text).toContain("image-1.png");
    const session = readSession(project);
    for (const [i, [url, init]] of request.mock.calls.slice(1, 3).entries()) {
      expect(url).toBe(
        "https://us.i.posthog.com/api/conversations/v1/widget/attachments",
      );
      expect(init.headers.has("Content-Type")).toBe(false);
      expect(init.body.get("widget_session_id")).toBe(session?.widget);
      expect(init.body.get("file").name).toBe(`image-${i + 1}.png`);
      expect(init.credentials).toBe("omit");
      expect(init.referrerPolicy).toBe("no-referrer");
    }
    expect(JSON.parse(request.mock.calls[3][1].body)).toMatchObject({
      attachment_ids: ids,
      ticket_id: id,
      message: "",
      widget_session_id: session?.widget,
    });
  });
  it("does not send a partial message or automatically retry on a bad upload receipt", async () => {
    const api = client();
    const file = new File(["test"], "test.png", { type: "image/png" });
    reply({ id: crypto.randomUUID() });
    reply({ id: "bad" });
    await expect(
      api.send(null, "caption", signal, [file, file]),
    ).rejects.toThrow(UploadError);
    expect(cache.saveSupportImage).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.some(([url]) => url.endsWith("/message"))).toBe(
      false,
    );
    await expect(
      prepareImages([new Blob([new Uint8Array(maxImageBytes + 1)])], 0),
    ).rejects.toThrow("size");
    await expect(prepareImages([file], 5)).rejects.toThrow("count");
  });
  it("isolates cached pictures by project, session, ticket, message and slot", async () => {
    const session = startSession(project);
    const api = createSupportClient(project, session);
    reply(config);
    const file = new File(["png"], "secret.png", { type: "image/png" });
    reply({ id: crypto.randomUUID() });
    reply({ id: crypto.randomUUID() });
    reply({ ticket_id: id, message_id: "m", created_at });
    await api.send(id, "sensitive", signal, [file, file]);
    const [[scope, key, generation, bytes], [, second]] =
      cache.saveSupportImage.mock.calls;
    expect(scope).toMatch(/^[a-f0-9]{64}$/);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(second).not.toEqual(key);
    expect(generation).toBe(7);
    expect(bytes).toBe(btoa("png"));
    expect(
      cache.supportCacheGeneration.mock.invocationCallOrder[0],
    ).toBeLessThan(request.mock.invocationCallOrder[0]);
    expect(cache.saveSupportImage.mock.invocationCallOrder[0]).toBeGreaterThan(
      request.mock.invocationCallOrder[3],
    );
    const reopened = createSupportClient(project, session);
    expect(reopened.ownsSession(readSession(project))).toBe(true);
    await reopened.cachedImage(id, "m", 0);
    await reopened.cachedImage(id, "m", 1);
    await reopened.cachedImage(crypto.randomUUID(), "m", 0);
    await reopened.cachedImage(id, "other", 0);
    await createSupportClient("other", session).cachedImage(id, "m", 0);
    await createSupportClient(project, startSession(project)).cachedImage(
      id,
      "m",
      0,
    );
    expect(reopened.ownsSession(readSession(project))).toBe(false);
    const loads = cache.loadSupportImage.mock.calls;
    expect(loads.slice(0, 2)).toEqual([
      [scope, key],
      [scope, second],
    ]);
    expect(new Set(loads.slice(0, 4).map((row) => row[1])).size).toBe(4);
    expect(new Set(loads.map((row) => row[0])).size).toBe(3);
    await reopened.clearImages();
    expect(cache.clearSupportSession).toHaveBeenCalledWith(scope);
    expect(request).toHaveBeenCalledTimes(4);
  });
  it("never caches a mismatched receipt or repeats delivery on cache failure", async () => {
    const api = client();
    const file = new File(["png"], "sample.png", { type: "image/png" });
    reply({ id: crypto.randomUUID() });
    reply({ ticket_id: crypto.randomUUID(), message_id: "bad", created_at });
    await expect(api.send(id, "", signal, [file])).rejects.toThrow();
    expect(cache.saveSupportImage).not.toHaveBeenCalled();
    cache.saveSupportImage.mockRejectedValueOnce(new Error("disk full"));
    reply({ id: crypto.randomUUID() });
    reply({ ticket_id: id, message_id: "good", created_at });
    await expect(api.send(id, "", signal, [file])).resolves.toMatchObject({
      sent: { id: "good" },
    });
    expect(cache.saveSupportImage).toHaveBeenCalledTimes(1);
    cache.supportCacheGeneration.mockRejectedValueOnce(
      new Error("unavailable"),
    );
    reply({ id: crypto.randomUUID() });
    reply({ ticket_id: id, message_id: "next", created_at });
    await expect(api.send(id, "", signal, [file])).resolves.toMatchObject({
      sent: { id: "next" },
    });
    expect(cache.saveSupportImage).toHaveBeenCalledTimes(1);
    cache.loadSupportImage.mockResolvedValueOnce("broken!");
    expect(await api.cachedImage(id, "good", 0)).toBeNull();
    expect(request).toHaveBeenCalledTimes(7);
  });
  it("refuses blank or oversized messages before network access", async () => {
    const api = client();
    for (const value of ["  ", "a".repeat(2001)])
      await expect(api.send(null, value, signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("does not bypass disabled support or an email requirement", async () => {
    for (const settings of [
      false,
      { enabled: true, requireEmail: true, token: "token" },
    ]) {
      reply({ conversations: settings });
      await expect(
        createSupportClient(project, startSession(project)).send(
          null,
          "text",
          signal,
        ),
      ).rejects.toThrow();
    }
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("rejects arbitrary ticket paths before making requests", async () => {
    const api = client();
    const path = `${id}/../other`;
    await expect(api.messages(path, signal)).rejects.toThrow();
    await expect(api.read(path, signal)).rejects.toThrow();
    await expect(api.send(path, "hello", signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it("checks the ticket on every page and receipt", async () => {
    const api = client();
    const ticket_id = crypto.randomUUID();
    reply({ ticket_id, message_id: "m", created_at });
    await expect(api.send(id, "hello", signal)).rejects.toThrow();
    reply({ ticket_id, messages: [], has_more: false, unread_count: 0 });
    await expect(api.messages(id, signal)).rejects.toThrow();
  });
  it("paginates tickets and filters private notes from message history", async () => {
    const api = client();
    const ticket = {
      id,
      created_at,
      last_message: null,
      status: "open",
      unread_count: 1,
    };
    reply({ results: [ticket], count: 2 });
    reply({ results: [{ ...ticket, id: crypto.randomUUID() }], count: 2 });
    expect(await api.tickets(signal)).toHaveLength(2);
    expect(new URL(request.mock.calls[2][0]).searchParams.get("offset")).toBe(
      "1",
    );
    const message = {
      id: "a",
      content: "hello",
      author_type: "customer",
      created_at,
    };
    reply({
      ticket_id: id,
      has_more: true,
      unread_count: 1,
      messages: [message],
    });
    reply({
      ticket_id: id,
      has_more: false,
      unread_count: 1,
      messages: [{ ...message, id: "b", is_private: true, content: "note" }],
    });
    const page = await api.messages(id, signal);
    expect(page.items.map((item) => item.text)).toEqual(["hello"]);
    expect(new URL(request.mock.calls[4][0]).searchParams.get("after")).toBe(
      created_at,
    );
    expect(mergeMessages(page.items, page.items)).toHaveLength(1);
  });
  it("only exposes public team images on the official media origin", async () => {
    const api = client();
    const url = `https://us-media.posthog.com/uploaded_media/${id}`;
    const rich_content = {
      type: "doc",
      content: [
        url,
        url,
        `${url}?token=hidden`,
        "data:image/png;base64,AA",
        `https://us-media.posthog.com.invalid/uploaded_media/${id}`,
      ].map((src) => ({ type: "image", attrs: { src } })),
    };
    const team = {
      id: "answer",
      author_type: "support",
      created_at,
      rich_content,
    };
    reply({
      ticket_id: id,
      has_more: false,
      unread_count: 0,
      messages: [
        team,
        { ...team, id: "private", is_private: true },
        {
          ...team,
          id: "self",
          author_type: "customer",
          content: "image-1.png",
          attachments: [null, { content_type: "image/png", url }],
        },
      ],
    });
    const { items } = await api.messages(id, signal);
    expect(items).toHaveLength(2);
    expect(items[0].pictures).toEqual([url]);
    expect(items[1].pictures).toBeUndefined();
    expect(items[1].imageSlots).toEqual([1]);
    expect(items[0].imageSlots).toBeUndefined();
    expect(cache.loadSupportImage).not.toHaveBeenCalled();
    expect(JSON.stringify(items)).not.toContain("token=hidden");
  });
  it("rejects a stalled cursor instead of fetching indefinitely", async () => {
    const api = client();
    reply({
      ticket_id: id,
      has_more: true,
      unread_count: 1,
      messages: [
        { id: "x", content: "hello", author_type: "human", created_at },
      ],
    });
    await expect(api.messages(id, signal, created_at)).rejects.toThrow(
      "Invalid cursor",
    );
  });
});
