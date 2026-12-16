import { cn } from "cn";
import type { ReactNode } from "react";
import { ChevronRightIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";

/** Optional details within a form or inspector. Drafts live in the parent. */
export function Disclosure({
  title,
  children,
  prominent = false,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  prominent?: boolean;
  className?: string;
}) {
  return (
    <Collapsible className={className}>
      <CollapsibleTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size={prominent ? "sm" : "xs"}
            data-static-press=""
            className={cn(
              "group h-auto min-h-6 max-w-full justify-start gap-1 px-1 text-left whitespace-normal aria-expanded:bg-transparent",
              !prominent && "font-normal text-muted-foreground",
            )}
          />
        }
      >
        <ChevronRightIcon
          aria-hidden
          className="group-aria-expanded:rotate-90"
        />
        {title}
      </CollapsibleTrigger>
      <CollapsibleContent>{children}</CollapsibleContent>
    </Collapsible>
  );
}
