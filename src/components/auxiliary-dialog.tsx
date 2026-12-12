import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

/** Secondary controls stay outside the document flow; drafts belong to the caller. */
export function AuxiliaryDialog({
  title,
  children,
  disabled,
  keepMounted,
}: {
  title: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  keepMounted?: boolean;
}) {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
          />
        }
      >
        {title}
      </DialogTrigger>
      <DialogContent
        scrollable="standard"
        padding="none"
        keepMounted={keepMounted}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-5 py-4">
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
