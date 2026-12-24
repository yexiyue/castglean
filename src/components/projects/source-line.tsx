import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { PlainButton } from "@/components/ui/button";
import type { TextLine } from "@/lib/bindings";
import { cn } from "@/lib/utils";

/** Unanalysed source remains compact and keeps its original line coordinates. */
export function SourceLine({
  line,
  heading = false,
  highlight,
  readableWidth = true,
  showLineNumbers = false,
  located = false,
  onSelect,
  children,
}: {
  line: TextLine;
  heading?: boolean;
  highlight?: { start: number; end: number } | null;
  readableWidth?: boolean;
  showLineNumbers?: boolean;
  located?: boolean;
  onSelect?: (anchor: HTMLElement | null) => void;
  children?: ReactNode;
}) {
  const { t } = useLingui();
  const bytes = new TextEncoder().encode(line.text);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const start = Math.max(line.start, highlight?.start ?? line.end);
  const end = Math.min(line.end, highlight?.end ?? line.start);
  const label = t`选择第 ${line.line + 1} 行`;
  const focusRow = !!onSelect && !showLineNumbers;
  return (
    // biome-ignore lint/a11y/useSemanticElements: This group contains selectable manuscript text and its actions, not form fields.
    <div
      data-source-row={line.line}
      data-source-heading={heading || undefined}
      data-source-byte={line.start}
      role="group"
      aria-label={focusRow ? label : undefined}
      aria-keyshortcuts={focusRow ? "Enter Shift+F10" : undefined}
      tabIndex={onSelect ? (focusRow ? 0 : -1) : undefined}
      className="group/source-row flex items-start py-1 focus-visible:outline focus-visible:-outline-offset-1 focus-visible:outline-ring [&:not(:has([data-segment-id]:hover))]:hover:bg-accent"
      onContextMenu={(event) => {
        if (!onSelect || window.getSelection()?.isCollapsed === false) return;
        event.preventDefault();
        onSelect(event.currentTarget);
      }}
      onKeyDown={(event) => {
        if (
          !onSelect ||
          event.nativeEvent.isComposing ||
          event.repeat ||
          !(
            event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10") ||
            (event.key === "Enter" &&
              !event.altKey &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              event.target === event.currentTarget)
          )
        )
          return;
        event.preventDefault();
        onSelect(
          event.target instanceof HTMLElement
            ? event.target
            : event.currentTarget,
        );
      }}
    >
      {showLineNumbers && (
        <PlainButton
          type="button"
          data-slot="source-line-number"
          className={cn(
            "w-12 self-start rounded-sm py-1.5 pr-3 pl-1 source-line-number select-none group-hover/source-row:text-accent-foreground focus-visible:text-foreground focus-visible:outline focus-visible:outline-ring",
            located && "font-medium text-foreground",
          )}
          aria-label={label}
          aria-haspopup="dialog"
          onClick={(event) => onSelect?.(event.currentTarget)}
        >
          {line.line + 1}
        </PlainButton>
      )}
      <div
        className={cn(
          "min-w-0 flex-1",
          readableWidth ? "px-[clamp(1rem,3%,2rem)]" : "px-3",
        )}
      >
        <pre
          data-source-line={line.line}
          onPointerUp={(event) => {
            if (
              event.button === 0 &&
              line.text.trim() &&
              window.getSelection()?.isCollapsed &&
              event.target instanceof Element &&
              !event.target.closest("[data-segment-id],button,[role=button]")
            ) {
              // A plain text click sets the passage without opening the line menu.
              onSelect?.(null);
            }
          }}
          className={cn(
            "min-w-0 font-sans leading-7 wrap-break-word whitespace-pre-wrap select-text",
            readableWidth && "mx-auto w-full max-w-3xl",
            heading ? "pb-3 text-xl font-semibold" : "text-base",
          )}
        >
          {children ??
            (start < end ? (
              <>
                {decoder.decode(bytes.subarray(0, start - line.start))}
                <mark className="bg-muted/20 text-inherit">
                  {decoder.decode(
                    bytes.subarray(start - line.start, end - line.start),
                  )}
                </mark>
                {decoder.decode(bytes.subarray(end - line.start))}
              </>
            ) : (
              line.text
            ))}
        </pre>
      </div>
    </div>
  );
}
