import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

interface StatusCapsuleContextValue {
  open: string | null;
  setOpen: Dispatch<SetStateAction<string | null>>;
}

const StatusCapsuleContext = createContext<StatusCapsuleContextValue | null>(
  null,
);

const CloseCapsuleContext = createContext<(() => void) | null>(null);

export function useCloseStatusCapsule() {
  return useContext(CloseCapsuleContext);
}

export function ComposerStatusRow({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  const value = useMemo(() => ({ open, setOpen }), [open]);
  return (
    <StatusCapsuleContext.Provider value={value}>
      <div
        data-slot="composer-status-row"
        className="flex max-w-full min-w-0 flex-wrap items-center justify-center gap-2 pb-2.5 empty:hidden"
      >
        {children}
      </div>
    </StatusCapsuleContext.Provider>
  );
}

export function StatusCapsule({
  id,
  icon,
  label,
  secondary,
  ariaLabel,
  title,
  popoverTitle,
  dataSubagentDirectory,
  className,
  popoverClassName,
  children,
}: {
  id: string;
  icon: ReactNode;
  label: ReactNode;
  secondary?: ReactNode;
  ariaLabel?: string;
  title?: string;
  popoverTitle?: string;
  dataSubagentDirectory?: boolean;
  className?: string;
  popoverClassName?: string;
  children: ReactNode;
}) {
  const shared = useContext(StatusCapsuleContext);
  const [localOpen, setLocalOpen] = useState(false);
  const setSharedOpen = shared?.setOpen;
  useEffect(
    () => () => {
      setSharedOpen?.((current) => (current === id ? null : current));
    },
    [id, setSharedOpen],
  );
  const open = shared ? shared.open === id : localOpen;
  const setOpen = (next: boolean) => {
    if (shared) shared.setOpen(next ? id : null);
    else setLocalOpen(next);
  };
  const close = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-status-capsule={id}
            data-subagent-directory={dataSubagentDirectory ? "" : undefined}
            aria-label={ariaLabel}
            title={title}
            className={cn(
              "h-8 max-w-60 min-w-0 shrink-0 gap-1.5 rounded-full border-border/80 bg-card/90 bg-clip-border px-2.5 text-xs font-medium text-foreground shadow-xs backdrop-blur-md hover:bg-accent/70 data-[popup-open]:border-foreground/20 data-[popup-open]:bg-accent/80 [&_svg:not([class*='size-'])]:size-3.5",
              className,
            )}
          />
        }
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {icon}
        </span>
        <span className="min-w-0 truncate">{label}</span>
        {secondary != null ? (
          <span className="flex shrink-0 items-center gap-1 text-xs font-normal text-muted-foreground tabular-nums">
            {secondary}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        sideOffset={8}
        data-status-capsule-content={id}
        className={cn(
          "max-h-[min(60dvh,24rem)] w-80 max-w-[calc(100vw-1.5rem)] gap-0 overflow-y-auto rounded-xl p-2",
          popoverClassName,
        )}
      >
        {popoverTitle ? (
          <PopoverTitle className="sr-only">{popoverTitle}</PopoverTitle>
        ) : null}
        <CloseCapsuleContext.Provider value={close}>
          {children}
        </CloseCapsuleContext.Provider>
      </PopoverContent>
    </Popover>
  );
}
