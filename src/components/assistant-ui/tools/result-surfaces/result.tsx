import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { type AppIcon, EllipsisIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/** Keep outcomes in the transcript. A single group owns the title, status and next action. */
export function AssistantResult({
  icon: Icon,
  title,
  status,
  warning,
  action,
  children,
  "data-casting-review": castingId,
  "data-split-review-card": splitId,
}: {
  "data-casting-review"?: string;
  "data-split-review-card"?: string;
  children: ReactNode;
  icon: AppIcon;
  title: ReactNode;
  status?: string;
  warning?: boolean;
  action?: ReactNode;
}) {
  return (
    <div
      data-slot="assistant-result"
      className="flex min-w-0 flex-col gap-2 rounded-lg border bg-background px-3 py-2.5 text-sm"
      data-casting-review={castingId}
      data-split-review-card={splitId}
    >
      <div className="flex min-h-6 min-w-0 items-center gap-1.5">
        <h3 className="flex min-w-0 flex-1 items-center gap-1.5 font-semibold wrap-anywhere">
          <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          {title}
        </h3>
        {status && (
          <span
            role="status"
            className={cn(
              "text-xs",
              warning ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {status}
          </span>
        )}
        {action}
      </div>
      {children}
    </div>
  );
}

export function ResultMenu({ children }: { children: ReactNode }) {
  const { t } = useLingui();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            className="-mr-1.5 text-muted-foreground"
            aria-label={t`更多结果操作`}
          />
        }
      >
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ResultActions({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-2 pt-0.5">
      {children}
    </div>
  );
}
