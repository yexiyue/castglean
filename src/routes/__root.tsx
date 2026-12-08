import { createRootRoute, Outlet } from "@tanstack/react-router";
import { DesktopShell } from "@/components/desktop-shell";
import { ChapterPlaybackProvider } from "@/components/projects/chapter-playback-provider";
import { RouteNotFound } from "@/components/route-states";
import { Toaster } from "@/components/ui/toast";
import { TooltipProvider } from "@/components/ui/tooltip";
import { VoicePlayerProvider } from "@/components/voices/voice-player";
import { DesktopSessionProvider } from "@/lib/desktop-session";
import { LocalProjectsProvider } from "@/lib/local-projects";

// 桌面外壳跨路由保留；工程数据、工程标签和视图会话分别管理。
export const Route = createRootRoute({
  notFoundComponent: RouteNotFound,
  component: () => (
    <TooltipProvider>
      <LocalProjectsProvider>
        <DesktopSessionProvider>
          <VoicePlayerProvider>
            <ChapterPlaybackProvider>
              <DesktopShell>
                <Outlet />
              </DesktopShell>
              {/* 应用唯一的短暂提示视口，跨路由保留在窗口顶部居中。 */}
              <Toaster />
            </ChapterPlaybackProvider>
          </VoicePlayerProvider>
        </DesktopSessionProvider>
      </LocalProjectsProvider>
    </TooltipProvider>
  ),
});
