import type { ReactNode } from "react";
import { ChevronLeftIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function SettingsPageHeader({
  title,
  titleId,
  back,
  action,
  className,
}: {
  title: ReactNode;
  titleId?: string;
  back?: { label: string; disabled: boolean; onClick: () => void };
  action?: ReactNode;
  className?: string;
}) {
  return (
    <header
      data-slot="settings-page-header"
      className={cn(
        "sticky top-0 z-10 flex min-h-16 shrink-0 items-center gap-3 bg-card pt-4 pb-2 sm:pt-5",
        className,
      )}
    >
      {back && (
        <Button
          variant="ghost"
          size="sm"
          className="-ml-2"
          disabled={back.disabled}
          onClick={back.onClick}
        >
          <ChevronLeftIcon data-icon="inline-start" aria-hidden />
          {back.label}
        </Button>
      )}
      <h1
        id={titleId}
        tabIndex={-1}
        data-slot="settings-heading"
        className="min-w-0 flex-1 text-xl leading-tight font-semibold wrap-anywhere outline-none"
      >
        {title}
      </h1>
      {action}
    </header>
  );
}
