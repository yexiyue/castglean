import { z } from "zod";
import { desktopPostHogConfig, US_INGEST } from "@/lib/posthog-config";

// The widget session grants ticket access. Never use it as a person identifier.
const sessionSchema = z.object({ widget: z.uuid(), contact: z.uuid() });
export type SupportSession = z.infer<typeof sessionSchema>;

export function supportProject() {
  const config = desktopPostHogConfig();
  if (config?.apiHost.replace(/\/+$/, "") !== US_INGEST) return null;
  return /^phc_\w+$/.test(config.apiKey) ? config.apiKey : null;
}

const storageKey = (project: string) => `castglean.support.${project}`;

export function readSession(project: string): SupportSession | null {
  const raw = localStorage.getItem(storageKey(project));
  return raw ? sessionSchema.parse(JSON.parse(raw)) : null;
}

export function startSession(project: string): SupportSession {
  const session = { widget: crypto.randomUUID(), contact: crypto.randomUUID() };
  localStorage.setItem(storageKey(project), JSON.stringify(session));
  return session;
}

export function forgetSession(project: string) {
  localStorage.removeItem(storageKey(project));
}

// Storage events are delivered to other windows sharing this WebView profile.
export function watchSession(project: string, sync: () => void) {
  const key = storageKey(project);
  function onStorage(event: StorageEvent) {
    if (
      event.storageArea === localStorage &&
      (event.key === key || event.key === null)
    )
      sync();
  }
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
