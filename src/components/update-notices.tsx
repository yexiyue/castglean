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
  if (phase === "available") return { phase, label: t`有新版` };
  if (phase === "ready") return { phase, label: t`待安装` };
  if (phase === "downloading" || phase === "verifying")
    return { phase, label: t`下载中` };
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
  const phase = snap?.status;
  const version = snap?.offer?.version;
  const notified = snap?.notified;
  const outcome = snap?.restarted;
  const activeNotice = useRef<string | null>(null);
  const shown = useRef(new Set<string>());
  const fromNotice = useRef("");
  const transferred = useRef("");
  const restarted = useRef(false);
  useEffect(watchUpdates, []);
  useEffect(() => {
    if (!about) direct.current = false;
    if (
      activeNotice.current &&
      (about ||
        !version ||
        !shown.current.has(version) ||
        phase === "downloading")
    ) {
      toast.close(activeNotice.current);
      activeNotice.current = null;
    }
    if (!phase || phase === "disabled") return;
    if (phase === "downloading" || phase === "verifying") {
      transferred.current = version ?? "";
      return;
    }
    if (phase !== "ready") transferred.current = "";
    if (!about && !onboardingCompleted) return;
    if (!version && (outcome == null || restarted.current)) return;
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
      if (outcome != null && !restarted.current && onboardingCompleted) {
        restarted.current = true;
        const current = appConfig.version;
        toast.add({
          title: outcome
            ? t`已更新至 ${current}`
            : t`更新未完成，当前版本为 ${current}`,
          actionProps: { children: t`查看`, onClick: () => open("about") },
        });
      }
      if (!version) return true;
      const ready = phase === "ready" && transferred.current === version;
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
      if (!onboardingCompleted) return true;
      if (
        ready ||
        (!notified && !shown.current.has(version) && phase === "available")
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
              activeNotice.current = null;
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
        activeNotice.current = notice;
      }
      return true;
    };
    if (!show()) {
      const timer = setInterval(() => {
        if (show()) clearInterval(timer);
      }, 1000);
      return () => clearInterval(timer);
    }
  }, [about, onboardingCompleted, open, phase, version, notified, outcome, t]);
  return null;
}
