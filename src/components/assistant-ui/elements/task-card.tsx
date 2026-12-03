"use client";

import { Children, type ComponentProps, type ReactNode } from "react";
import {
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  LoaderCircleIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type TaskCardState =
  | "working"
  | "waiting"
  | "done"
  | "failed"
  | "cancelled";

const isRenderable = (node: ReactNode) =>
  node !== undefined && node !== null && node !== false && node !== true;

export function TaskStateIcon({
  state,
  className,
}: {
  state: TaskCardState;
  className?: string;
}) {
  if (state === "done") {
    return (
      <CheckIcon
        aria-hidden
        className={cn("size-3.5 shrink-0 text-emerald-500", className)}
      />
    );
  }
  if (state === "failed") {
    return (
      <XIcon
        aria-hidden
        className={cn("text-destructive size-3.5 shrink-0", className)}
      />
    );
  }
  if (state === "cancelled") {
    return (
      <BanIcon
        aria-hidden
        className={cn("text-muted-foreground size-3.5 shrink-0", className)}
      />
    );
  }
  if (state === "working") {
    return (
      <LoaderCircleIcon
        aria-hidden
        className={cn(
          "text-muted-foreground size-3.5 shrink-0 animate-spin motion-reduce:animate-none",
          className,
        )}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "border-foreground/35 m-1 size-1.5 shrink-0 rounded-full border",
        className,
      )}
    />
  );
}

export function TaskCard({
  label,
  meta,
  state,
  elapsed,
  actions,
  result,
  trailing,
  open,
  onOpenChange,
  children,
  className,
  ...props
}: Omit<
  ComponentProps<"div">,
  "children" | "label" | "state" | "result" | "open" | "onOpenChange"
> & {
  label: string;
  meta?: string | undefined;
  state: TaskCardState;
  elapsed?: string | undefined;
  actions?: ReactNode | undefined;
  result?: ReactNode | undefined;
  /** Row-end controls that sit beside the disclosure instead of inside it. */
  trailing?: ReactNode | undefined;
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children?: ReactNode | undefined;
}) {
  const hasTranscript = Children.toArray(children).length > 0;

  return (
    <div
      data-slot="task-card"
      data-state={state}
      className={cn("w-full min-w-0 space-y-1", className)}
      {...props}
    >
      <Collapsible className="contents" open={open} onOpenChange={onOpenChange}>
        <div data-slot="task-card-header" className="flex min-w-0 items-center">
          <CollapsibleTrigger
            render={<Button variant="ghost" />}
            disabled={!hasTranscript || (open !== undefined && !onOpenChange)}
            className="group/task-card h-auto min-w-0 flex-1 justify-start gap-2 rounded-md px-1 py-1.5 text-start disabled:opacity-100"
          >
            <TaskStateIcon state={state} />
            <span className="min-w-0 flex-1 truncate text-sm">{label}</span>
            {meta !== undefined && (
              <span
                className={cn(
                  "text-muted-foreground max-w-24 shrink-0 truncate",
                )}
              >
                {meta}
              </span>
            )}
            {elapsed !== undefined && (
              <span
                className={
                  "text-muted-foreground shrink-0 text-xs tabular-nums"
                }
              >
                {elapsed}
              </span>
            )}
            {hasTranscript && (
              <ChevronRightIcon
                aria-hidden
                className="size-3 shrink-0 text-muted-foreground transition-transform duration-200 group-aria-expanded/task-card:rotate-90 motion-reduce:transition-none"
              />
            )}
          </CollapsibleTrigger>
          {isRenderable(trailing) && (
            <div
              data-slot="task-card-trailing"
              className="flex shrink-0 items-center gap-0.5 pe-1"
            >
              {trailing}
            </div>
          )}
        </div>
        {isRenderable(actions) && (
          <div data-slot="task-card-actions" className="py-1 ps-6">
            {actions}
          </div>
        )}
        {hasTranscript && (
          <CollapsibleContent
            data-slot="task-card-transcript"
            className="flex flex-col gap-2 py-1 ps-6"
          >
            {children}
          </CollapsibleContent>
        )}
      </Collapsible>
      {isRenderable(result) && (
        <div
          data-slot="task-card-result"
          className="py-1 ps-6 text-xs leading-relaxed text-muted-foreground"
        >
          {result}
        </div>
      )}
    </div>
  );
}
