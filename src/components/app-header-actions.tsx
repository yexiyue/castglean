import { useLingui } from "@lingui/react/macro";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactElement } from "react";
import {
  CheckIcon,
  DownloadIcon,
  type FillableIcon,
  HomeIcon,
  MessageCircleQuestionIcon,
  SettingsIcon,
} from "@/components/icons";
import { useSupportLauncher } from "@/components/support/support-provider";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useUpdateBadge } from "@/components/update-notices";
import { useOpenSettings } from "@/lib/desktop-session";
import { useUpdatePhase } from "@/lib/desktop-updates";
import { cn } from "@/lib/utils";

export function RailItem({
  active,
  className,
  icon: Icon,
  label,
  render,
  badge,
}: {
  active: boolean;
  className?: string;
  icon: FillableIcon;
  label: string;
  render: ReactElement;
  badge?: ReactElement | null;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={render}
        aria-current={active ? "page" : undefined}
        aria-label={label}
        data-static-press=""
        className={buttonVariants({
          variant: "ghost",
          size: "icon-lg",
          className: cn(
            "text-muted-foreground transition-none active:bg-foreground/12 aria-[current=page]:bg-foreground/10 aria-[current=page]:text-foreground aria-[current=page]:hover:bg-foreground/12 aria-[current=page]:active:bg-foreground/14",
            className,
          ),
        })}
      >
        <span aria-hidden="true" data-slot="rail-icon" data-selected={active}>
          <Icon className="size-5" data-icon="outline" />
          <Icon className="size-5" data-icon="filled" filled />
        </span>
        {badge}
      </TooltipTrigger>
      <TooltipContent side="right" sideOffset={10}>
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

export function RailHomeLink() {
  const { t } = useLingui();
  const active = useLocation({
    select: (location) => location.pathname === "/",
  });
  const label = t({
    comment: "侧栏房屋图标，返回工程列表",
    message: "工程首页",
  });
  return (
    <RailItem
      active={active}
      className="relative top-2"
      icon={HomeIcon}
      label={label}
      render={<Link to="/" activeOptions={{ exact: true }} />}
    />
  );
}

function SettingsTrigger() {
  const { t } = useLingui();
  const openSettings = useOpenSettings();
  const badge = useUpdateBadge();
  const phase = useUpdatePhase();
  const Marker = phase === "ready" ? CheckIcon : DownloadIcon;
  const settings = t({ comment: "打开应用设置", message: "设置" });
  const { pathname } = useLocation();
  const active = pathname === "/settings";
  return (
    <RailItem
      active={active}
      icon={SettingsIcon}
      className="relative"
      badge={
        badge ? (
          <span
            aria-hidden="true"
            className={cn(
              "absolute top-0.5 right-0.5 flex items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background",
              phase === "available" ? "size-2" : "size-3",
            )}
          >
            {phase !== "available" && <Marker className="size-2.5" />}
          </span>
        ) : null
      }
      label={badge ? `${settings} · ${badge}` : settings}
      render={
        <Button
          variant="ghost"
          size="icon-lg"
          onClick={(event) => openSettings(undefined, event.currentTarget)}
          data-settings-opener="gear"
        />
      }
    />
  );
}

/** 应用级侧栏底部：设置入口固定在最左侧底部。 */
export function RailFooter() {
  const { t } = useLingui();
  const support = useSupportLauncher();
  return (
    <div
      data-slot="rail-footer"
      className="mt-auto flex shrink-0 flex-col items-center justify-center gap-1 pb-3"
    >
      {support && (
        <div className="relative">
          <RailItem
            active={false}
            icon={MessageCircleQuestionIcon}
            label={support.unread ? t`意见反馈，有新回复` : t`意见反馈`}
            render={
              <Button
                variant="ghost"
                size="icon-lg"
                aria-haspopup="dialog"
                onClick={support.open}
              />
            }
          />
          {support.unread && (
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-1 right-1 size-2 rounded-full bg-destructive ring-2 ring-sidebar"
            />
          )}
        </div>
      )}
      <SettingsTrigger />
    </div>
  );
}
