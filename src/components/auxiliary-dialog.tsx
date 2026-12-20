import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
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
      <DialogContent scrollable="standard" keepMounted={keepMounted}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>{children}</DialogBody>
      </DialogContent>
    </Dialog>
  );
}
