import { useLingui } from "@lingui/react/macro";
import { Link, useLocation } from "@tanstack/react-router";
import type { ReactElement } from "react";
import {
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
import { useOpenSettings } from "@/lib/desktop-session";
import { cn } from "@/lib/utils";

export function RailItem({
  active,
  className,
  icon: Icon,
  label,
  render,
}: {
  active: boolean;
  className?: string;
  icon: FillableIcon;
  label: string;
  render: ReactElement;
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
  const { pathname } = useLocation();
  const active = pathname === "/settings";
  return (
    <RailItem
      active={active}
      icon={SettingsIcon}
      label={t({ comment: "打开应用设置", message: "设置" })}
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
