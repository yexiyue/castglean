import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import { InspectorHeader } from "@/components/inspector-header";
import { cn } from "@/lib/utils";

const nestedOverlaySelector =
  '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="combobox-content"], [data-slot="select-content"]';

/** Keep the search and pagination mounted when the inspector covers a narrow list. */
export function VoiceInspectorSplit({
  activeId,
  inspector,
  children,
}: {
  activeId?: string;
  inspector?: ReactNode;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    if (activeId) {
      opener.current = root.querySelector('button[aria-current="true"]');
      return;
    }
    if (!opener.current) return;
    // Preserve focus if the user closed the inspector by filtering the list.
    if (document.activeElement === document.body) {
      const button = opener.current;
      const target =
        button.isConnected && !button.closest("[inert]")
          ? button
          : root.querySelector<HTMLElement>('input[type="search"]');
      target?.focus({ preventScroll: true });
    }
    opener.current = null;
  }, [activeId]);
  return (
    <div className="@container/voice-split relative flex min-h-0 flex-1 overflow-hidden">
      <div
        ref={list}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col",
          activeId && "invisible @min-[48rem]/voice-split:visible",
        )}
      >
        {children}
      </div>
      {inspector}
    </div>
  );
}

export function VoiceInspector({
  title,
  titleContent,
  actions,
  onClose,
  children,
  className,
}: {
  title: string;
  titleContent?: ReactNode;
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  className?: string;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector(nestedOverlaySelector)
      ) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <section
      aria-label={title}
      data-slot="voice-inspector"
      tabIndex={-1}
      className={cn(
        "absolute inset-0 flex min-w-0 flex-col overflow-hidden bg-card outline-none @min-[48rem]/voice-split:static @min-[48rem]/voice-split:w-[22rem] @min-[48rem]/voice-split:shrink-0 @min-[48rem]/voice-split:border-l @min-[60rem]/voice-split:w-[26rem] @min-[74rem]/voice-split:w-[28rem]",
        className,
      )}
    >
      <InspectorHeader
        headingRef={heading}
        title={title}
        titleContent={titleContent}
        actions={actions}
        onClose={onClose}
      />
      {children}
    </section>
  );
}
