import type { ReactNode } from "react";
import { CircleAlertIcon } from "@/components/icons";

/**
 * Cross-route recovery strip shown only when a host operation enters recovery
 * (never during a normal in-flight submission). Uses muted surface tokens so it
 * stays subordinate to the main workspace chrome.
 */
export function RecoveryBanner({
  title,
  description,
  error,
  actions,
}: {
  title: ReactNode;
  description: ReactNode;
  error?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-muted/60 px-4 py-2 text-xs text-foreground"
    >
      <CircleAlertIcon
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0 flex-1 wrap-anywhere">
        <span className="font-medium">{title}</span>
        <span className="block text-muted-foreground">{description}</span>
        {error && <span className="block text-destructive">{error}</span>}
      </div>
      {actions && (
        <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
      )}
    </div>
  );
}
