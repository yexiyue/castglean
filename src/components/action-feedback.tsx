import type { ReactNode } from "react";
import { CircleAlertIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";

/** A recoverable issue anchored in the toolbar that owns the action. */
export function ActionFeedback({
  message,
  children,
}: {
  message: string;
  children: ReactNode;
}) {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={message}
            title={message}
          />
        }
      >
        <CircleAlertIcon className="text-destructive" />
      </PopoverTrigger>
      <span className="sr-only" role="status">
        {message}
      </span>
      <PopoverContent
        align="start"
        className="max-w-[calc(100vw-1rem)] gap-3 p-3"
      >
        <PopoverTitle className="leading-relaxed font-normal">
          {message}
        </PopoverTitle>
        <div className="flex flex-wrap gap-2">{children}</div>
      </PopoverContent>
    </Popover>
  );
}
