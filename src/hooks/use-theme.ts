import { useSyncExternalStore } from "react";

function subscribe(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class"],
  });
  return () => observer.disconnect();
}
function snapshot() {
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}
/** Shared transient appearance state, including changes made by the design preview. */
export function useTheme() {
  const theme = useSyncExternalStore(subscribe, snapshot, () => "light");
  function setTheme(value: string) {
    if (value !== "dark" && value !== "light") return;
    const root = document.documentElement;
    if (root.classList.contains("dark") === (value === "dark")) return;
    root.dataset.switchingTheme = "";
    root.classList.toggle("dark", value === "dark");
    // Commit both palettes together, even when a covered WebView has no frames.
    // Restore normal hover and focus transitions before the next interaction.
    void root.offsetWidth;
    delete root.dataset.switchingTheme;
  }
  return { theme, setTheme };
}
