// Adapted from the assistant-ui Approval Card action row.
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function ApprovalActions({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-slot="approval-actions"
      className={cn("flex min-h-8 flex-wrap items-center gap-2", className)}
    >
      {children}
    </div>
  );
}
