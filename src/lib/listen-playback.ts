import { pauseChapterPlayback } from "./chapter-playback";

let blocked = false;
const stops = new Set<() => void>();

export function listenPlaybackBlocked() {
  return blocked;
}

export function onListenPlaybackBlock(stop: () => void) {
  stops.add(stop);
  return () => {
    stops.delete(stop);
  };
}

// The main window owns this lock from before openListen until handoff. The
// recorder window has its own player and must release its lease before start.
export function setListenPlaybackBlocked(next: boolean) {
  if (blocked === next) return;
  blocked = next;
  if (!blocked) return;
  pauseChapterPlayback();
  for (const stop of stops) stop();
  try {
    const root = document.documentElement;
    localStorage.setItem("listen-locale", root.lang === "en" ? "en" : "zh");
    localStorage.setItem(
      "listen-theme",
      root.classList.contains("dark") ? "dark" : "light",
    );
  } catch {
    // Appearance preferences are optional when web storage is disabled.
  }
}
