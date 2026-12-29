import { wireReason } from "./ipc-fault";

// An async wrapper changes Promise identity. Browser rejection events can
// arrive after zero-delay timers. Limit fallback matching to the propagation
// window and to known wire codes, never cache rejection text.
const propagationMs = 1000;
const objects = new WeakMap<object, number>();
const codes = new Map<string, number>();

// A new command is always an independent attempt, even for the same code.
export function rememberIpcFailure(error: unknown) {
  const expires = performance.now() + propagationMs;
  if (typeof error === "object" && error !== null) objects.set(error, expires);
  if (typeof error === "string" && wireReason(error) !== undefined)
    codes.set(error, expires);
}

export function claimFrontendFault(error: unknown): boolean {
  const now = performance.now();
  if (typeof error === "string") return (codes.get(error) ?? -1) <= now;
  if (typeof error === "object" && error !== null) {
    if ((objects.get(error) ?? -1) > now) return false;
    objects.set(error, now + propagationMs);
  }
  return true;
}
