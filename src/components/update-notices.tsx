import { useLingui } from "@lingui/react/macro";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { toast } from "@/components/ui/toast";
import { commands } from "@/lib/bindings";
import { useOpenSettings } from "@/lib/desktop-session";
import { useUpdate, useUpdatePhase, watchUpdates } from "@/lib/desktop-updates";
import { useOnboardingState } from "@/lib/onboarding-state";
import appConfig from "../../src-tauri/tauri.conf.json";

export function useUpdateBadge() {
  const { t } = useLingui();
  const phase = useUpdatePhase();
  if (phase === "available") return t`有新版`;
  if (phase === "ready") return t`待安装`;
  if (phase === "downloading" || phase === "verifying") return t`下载中`;
  return null;
}
export function UpdateNotices() {
  const { t } = useLingui();
  const { onboardingCompleted } = useOnboardingState();
  const open = useOpenSettings();
  const about = useLocation({
    select: (l) => l.pathname === "/settings" && l.search.section === "about",
  });
  const direct = useRef(about);
  const snap = useUpdate();
  const shown = useRef(new Set<string>());
  const fromNotice = useRef("");
  const transferred = useRef("");
  const restarted = useRef(false);
  useEffect(watchUpdates, []);
  useEffect(() => {
    if (!about) direct.current = false;
    if (!snap || snap.status === "disabled") return;
    const version = snap.offer?.version;
    if (version && ["downloading", "verifying"].includes(snap.status))
      transferred.current = version;
    const show = () => {
      if (
        document.hidden ||
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '[role="dialog"]:not([aria-modal="false"]),[role="alertdialog"]',
          ),
        ).some((dialog) => dialog.getClientRects().length > 0)
      )
        return false;
      if (snap.restarted != null && !restarted.current && onboardingCompleted) {
        restarted.current = true;
        const current = appConfig.version;
        toast.add({
          title: snap.restarted
            ? t`已更新至 ${current}`
            : t`更新未完成，当前版本为 ${current}`,
          actionProps: { children: t`查看`, onClick: () => open("about") },
        });
      }
      if (!version) return true;
      const ready = snap.status === "ready" && transferred.current === version;
      if (ready && (about || onboardingCompleted)) transferred.current = "";
      if (about) {
        if (!shown.current.has(`view${version}`)) {
          shown.current.add(`view${version}`);
          shown.current.add(version);
          void commands
            .desktopUpdateIntent(
              version,
              fromNotice.current === version
                ? "notification"
                : direct.current
                  ? "direct"
                  : "viewed",
            )
            .catch(() => {});
        }
        return true;
      }
      if (!onboardingCompleted) return false;
      if (
        ready ||
        (!snap.notified &&
          !shown.current.has(version) &&
          snap.status === "available")
      ) {
        shown.current.add(version);
        void commands.desktopUpdateIntent(version, "notified").catch(() => {});
        const notice = toast.add({
          title: ready
            ? t`${version} 已下载，可稍后安装`
            : t`发现新版本 ${version}`,
          actionProps: {
            children: t`查看更新`,
            onClick: () => {
              toast.close(notice);
              fromNotice.current = version;
              open(
                "about",
                document.querySelector<HTMLElement>(
                  '[data-settings-opener="gear"]',
                ) ?? undefined,
              );
            },
          },
        });
      }
      return true;
    };
    if (!show()) {
      const timer = setInterval(() => {
        if (show()) clearInterval(timer);
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [about, onboardingCompleted, open, snap, t]);
  return null;
}
