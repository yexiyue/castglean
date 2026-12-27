import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usDesktopProjectKey } from "@/lib/posthog-config";
import { createSupportClient } from "./client";
import { mergeMessages } from "./model";
import { forgetSession, readSession, startSession } from "./session";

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
