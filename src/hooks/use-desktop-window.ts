import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopPlatform } from "@/lib/bindings";
import { commands } from "@/lib/bindings";
import { observeDesktopPlatform } from "@/lib/direct-transport";

type WindowState = {
  platform: DesktopPlatform | "browser";
  focused: boolean;
  maximized: boolean;
  fullscreen: boolean;
};

type WindowAction = "minimize" | "maximize" | "close";

/** Native state stays authoritative, including changes made through OS shortcuts. */
export function useDesktopWindow() {
  const desktop = isTauri();
  const [state, setState] = useState<WindowState>({
    platform: "browser",
    focused: true,
    maximized: false,
    fullscreen: false,
  });
  const [readFailed, setReadFailed] = useState(false);
  const [failedAction, setFailedAction] = useState<WindowAction | null>(null);
  const actionRequest = useRef(0);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry native state reads and event registration on demand.
  useEffect(() => {
    if (!desktop) return;
    const window = getCurrentWindow();
    let platform: DesktopPlatform | undefined;
    let disposed = false;
    let registrationFailed = false;
    let sequence = 0;
    const stops: (() => void)[] = [];
    async function refresh() {
      const current = ++sequence;
      try {
        const [observedPlatform, focused, maximized, fullscreen] =
          await Promise.all([
            platform ?? commands.desktopPlatform(),
            window.isFocused(),
            window.isMaximized(),
            window.isFullscreen(),
          ]);
        if (!disposed && current === sequence) {
          platform = observedPlatform;
          observeDesktopPlatform(observedPlatform);
          setState({ platform, focused, maximized, fullscreen });
          setReadFailed(registrationFailed);
        }
      } catch {
        if (!disposed && current === sequence) setReadFailed(true);
      }
    }
    function retain(stop: () => void) {
      if (disposed) stop();
      else stops.push(stop);
    }
    void Promise.all([
      window.onResized(() => void refresh()).then(retain),
      window.onFocusChanged(() => void refresh()).then(retain),
      window.onScaleChanged(() => void refresh()).then(retain),
    ])
      .then(refresh)
      .catch(() => {
        registrationFailed = true;
        if (!disposed) void refresh();
      });
    return () => {
      disposed = true;
      for (const stop of stops) stop();
    };
  }, [desktop, attempt]);
  const perform = useCallback(
    async (action: WindowAction) => {
      if (!desktop) return;
      const request = ++actionRequest.current;
      setFailedAction(null);
      try {
        const window = getCurrentWindow();
        if (action === "minimize") await window.minimize();
        else if (action === "maximize") await window.toggleMaximize();
        else await window.close();
      } catch {
        if (request === actionRequest.current) setFailedAction(action);
      }
    },
    [desktop],
  );
  function retry() {
    if (failedAction) void perform(failedAction);
    else setAttempt((n) => n + 1);
  }
  return { ...state, desktop, readFailed, failedAction, perform, retry };
}
