import {
  createRootRoute,
  Outlet,
  useRouterState,
} from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { DesktopShell } from "@/components/desktop-shell";
import { ChapterPlaybackProvider } from "@/components/projects/chapter-playback-provider";
import { RouteNotFound } from "@/components/route-states";
import { SupportProvider } from "@/components/support/support-provider";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { VoicePlayerProvider } from "@/components/voices/voice-player";
import { DesktopSessionProvider } from "@/lib/desktop-session";
import { LocalProjectsProvider } from "@/lib/local-projects";
import { useOnboardingState } from "@/lib/onboarding-state";
import { capturePageview } from "@/lib/telemetry";

function TelemetryBridge() {
  const { telemetry, telemetryDisabled } = useOnboardingState();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const lastPathRef = useRef<string | null>(null);

  useEffect(() => {
    if (telemetryDisabled || !telemetry.analyticsEnabled) {
      lastPathRef.current = null;
      return;
    }
    if (lastPathRef.current === pathname) return;
    lastPathRef.current = pathname;
    capturePageview(pathname);
  }, [pathname, telemetry.analyticsEnabled, telemetryDisabled]);

  return null;
}

// 桌面外壳跨路由保留；工程数据、工程标签和视图会话分别管理。
export const Route = createRootRoute({
  notFoundComponent: RouteNotFound,
  component: () => (
    <TooltipProvider>
      <LocalProjectsProvider>
        <DesktopSessionProvider>
          <VoicePlayerProvider>
            <ChapterPlaybackProvider>
              <TelemetryBridge />
              <SupportProvider>
                <DesktopShell>
                  <Outlet />
                </DesktopShell>
              </SupportProvider>
              {/* 应用唯一的短暂提示视口，跨路由保留在窗口顶部居中。 */}
              <Toaster />
            </ChapterPlaybackProvider>
          </VoicePlayerProvider>
        </DesktopSessionProvider>
      </LocalProjectsProvider>
    </TooltipProvider>
  ),
});
