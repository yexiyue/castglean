import { useSyncExternalStore } from "react";

// The hero, links and features hydrate as independent Astro islands.
// Only run a continuous border animation while there's a working pause control.
const listeners = new Set<() => void>();
const preference = () => matchMedia("(prefers-reduced-motion: reduce)");
let ready = false;
let paused = false;

function subscribe(notify: () => void) {
  const media = preference();
  listeners.add(notify);
  media.addEventListener("change", notify);
  return () => {
    listeners.delete(notify);
    media.removeEventListener("change", notify);
  };
}

export function setBackdropReady(value: boolean) {
  ready = value;
  listeners.forEach((notify) => notify());
}

export function toggleMotion() {
  paused = !paused;
  listeners.forEach((notify) => notify());
}

function snapshot() {
  if (preference().matches) return "reduce";
  if (!ready) return "interactive";
  return paused ? "paused" : "play";
}

export function useMotion() {
  return useSyncExternalStore(subscribe, snapshot, () => "reduce");
}

export function useEffectsEnabled() {
  const mode = useMotion();
  return mode === "play" || mode === "interactive";
}
