import type { ReactNode } from "react";
import { ChevronLeftIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";

export function SettingsPageHeader({
  title,
  titleId,
  back,
  action,
}: {
  title: ReactNode;
  titleId?: string;
  back?: { label: string; disabled: boolean; onClick: () => void };
  action?: ReactNode;
}) {
  return (
    <header
      data-slot="settings-page-header"
      className="sticky top-0 z-10 flex min-h-14 shrink-0 items-center gap-3 border-b bg-card py-2"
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
        className="min-w-0 flex-1 text-base font-semibold wrap-anywhere outline-none"
      >
        {title}
      </h1>
      {action}
    </header>
  );
}
