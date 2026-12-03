"use client";

import { type ElementType, type ReactNode, Children } from "react";
import {
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  LoaderCircleIcon,
  XIcon,
} from "@/components/icons";
import type { ActivityState } from "@/components/assistant-ui/utils/activity";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

const ICON = "size-3.5 shrink-0";

/**
 * A finished step shows what kind of step it was; a tick stands in when the
 * kind has no icon of its own.
 */
export function ActivityStateIcon({
  state,
  icon: KindIcon,
  className,
}: {
  state: ActivityState;
  icon?: ElementType | undefined;
  className?: string | undefined;
}) {
  if (state === "done") {
    return KindIcon ? (
      <KindIcon
        aria-hidden
        className={cn(ICON, "text-muted-foreground", className)}
      />
    ) : (
      <CheckIcon
        aria-hidden
        className={cn(ICON, "text-muted-foreground/70", className)}
      />
    );
  }
  if (state === "failed") {
    return (
      <XIcon aria-hidden className={cn(ICON, "text-destructive", className)} />
    );
  }
  if (state === "waiting") {
    return (
      <CircleAlertIcon
        aria-hidden
        className={cn(ICON, "text-warning-foreground", className)}
      />
    );
  }
  if (state === "cancelled") {
    return (
      <BanIcon
        aria-hidden
        className={cn(ICON, "text-muted-foreground/70", className)}
      />
    );
  }
  return (
    <LoaderCircleIcon
      aria-hidden
      className={cn(
        ICON,
        "text-muted-foreground animate-spin motion-reduce:animate-none",
        className,
      )}
    />
  );
}

/**
 * One line of an activity list. Its detail opens in place, under the line,
 * and pushes nothing else around: the line keeps its place and the list
 * scrolls instead.
 */
export function ActivityRow({
  label,
  detail,
  icon,
  state,
  elapsed,
  trailing,
  open,
  onOpenChange,
  children,
  toolCallId,
}: {
  toolCallId?: string | undefined;
  label: ReactNode;
  /** A short qualifier after the label, such as a line number. */
  detail?: ReactNode | undefined;
  icon?: ElementType | undefined;
  state: ActivityState;
  elapsed?: string | undefined;
  /** Row-end controls that sit beside the disclosure instead of inside it. */
  trailing?: ReactNode | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children?: ReactNode | undefined;
}) {
  const hasDetail = Children.toArray(children).length > 0;

  return (
    <div
      data-slot="activity-row"
      data-state={state}
      className="min-w-0"
      data-tool-call-id={toolCallId}
    >
      <Collapsible className="contents" open={open} onOpenChange={onOpenChange}>
        <div
          data-slot="activity-row-header"
          className="flex min-w-0 items-center"
        >
          <CollapsibleTrigger
            render={<Button variant="ghost" />}
            disabled={!hasDetail}
            className="group/activity-row text-muted-foreground hover:text-foreground h-auto min-w-0 flex-1 justify-start gap-2 rounded-md px-1.5 py-1 text-start text-xs font-normal disabled:opacity-100"
          >
            <ActivityStateIcon state={state} icon={icon} />
            <span
              data-slot="activity-row-label"
              className="min-w-0 flex-1 truncate"
            >
              {label}
            </span>
            {detail ? (
              <span
                data-slot="activity-row-detail"
                className="max-w-45 shrink-0 truncate opacity-80"
              >
                {detail}
              </span>
            ) : null}
            {elapsed !== undefined && (
              <span
                data-slot="activity-row-elapsed"
                className="shrink-0 tabular-nums opacity-80"
              >
                {elapsed}
              </span>
            )}
            {hasDetail && (
              <ChevronRightIcon
                aria-hidden
                className="size-3 shrink-0 opacity-70 transition-transform duration-200 group-aria-expanded/activity-row:rotate-90 motion-reduce:transition-none"
              />
            )}
          </CollapsibleTrigger>
          {trailing ? (
            <div
              data-slot="activity-row-trailing"
              className="flex shrink-0 items-center gap-0.5 pe-1"
            >
              {trailing}
            </div>
          ) : null}
        </div>
        {hasDetail && (
          <CollapsibleContent
            data-slot="activity-row-detail"
            className="flex flex-col gap-2 py-1 ps-7"
          >
            {children}
          </CollapsibleContent>
        )}
      </Collapsible>
    </div>
  );
}
