import { cn } from "cn";
import type * as React from "react";
import {
  type AppIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleMinusIcon,
  CircleXIcon,
  ClockIcon,
  LoaderCircleIcon,
} from "@/components/icons";

export type StatusTone =
  | "success"
  | "idle"
  | "pending"
  | "warning"
  | "stopped"
  | "running"
  | "error";

const TONE_SPEC: Record<
  StatusTone,
  { icon: AppIcon; iconClass: string; textClass: string }
> = {
  success: {
    icon: CircleCheckIcon,
    iconClass: "text-success",
    textClass: "font-medium text-foreground",
  },
  idle: {
    icon: CircleDashedIcon,
    iconClass: "text-muted-foreground/70",
    textClass: "text-muted-foreground",
  },
  pending: {
    icon: ClockIcon,
    iconClass: "text-warning-foreground",
    textClass: "font-medium text-warning-foreground",
  },
  warning: {
    icon: CircleAlertIcon,
    iconClass: "text-warning-foreground",
    textClass: "font-medium text-warning-foreground",
  },
  stopped: {
    icon: CircleMinusIcon,
    iconClass: "text-muted-foreground",
    textClass: "text-muted-foreground",
  },
  running: {
    icon: LoaderCircleIcon,
    iconClass: "text-foreground motion-safe:animate-spin",
    textClass: "font-medium text-foreground",
  },
  error: {
    icon: CircleXIcon,
    iconClass: "text-destructive",
    textClass: "font-medium text-destructive",
  },
};

/**
 * 全站统一的状态指示原语（语义小图标 + 文字），用于表格、卡片与详情面板。
 * 通过形状与颜色双重编码区分状态，不叠加胶囊底色，避免与可点击按钮混淆。
 */
export function StatusIndicator({
  tone,
  children,
  className,
  role,
}: {
  tone: StatusTone;
  children: React.ReactNode;
  className?: string;
  role?: React.AriaRole;
}) {
  const { icon: Icon, iconClass, textClass } = TONE_SPEC[tone];
  return (
    <span
      data-slot="status-indicator"
      data-tone={tone}
      role={role}
      className={cn(
        "inline-flex items-center gap-1.5 text-xs whitespace-nowrap",
        textClass,
        className,
      )}
    >
      <Icon aria-hidden="true" className={cn("size-3.5 shrink-0", iconClass)} />
      <span>{children}</span>
    </span>
  );
}
