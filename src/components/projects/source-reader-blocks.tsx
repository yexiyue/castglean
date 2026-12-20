import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { TextLine } from "@/lib/bindings";
import {
  isBlankSourceLine,
  type SourceDisplay,
} from "@/lib/projects/source-whitespace";
import type { SourceWindow } from "@/lib/projects/source-window";
import { cn } from "@/lib/utils";

function MeasuredBlock({
  from,
  onMeasure,
  children,
}: {
  from: number;
  onMeasure: (from: number, height: number) => void;
  children: ReactNode;
}) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = element.current;
    if (!node) return;
    const measure = () => {
      const height = node.getBoundingClientRect().height;
      if (height) onMeasure(from, height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [from, onMeasure]);
  return (
    <div
      ref={element}
      data-source-block={from}
      className="mx-auto w-full max-w-3xl"
    >
      {children}
    </div>
  );
}

/** Render hydrated blocks and preserve unhydrated geometry with aggregate spacers. */
export function SourceReaderBlocks({
  positions,
  retained,
  store,
  display,
  renderLine,
  onMeasure,
}: {
  positions: readonly { from: number; to: number; height: number }[];
  retained: ReadonlySet<number>;
  store: SourceWindow;
  display: SourceDisplay;
  renderLine: (line: TextLine) => ReactNode;
  onMeasure: (from: number, height: number) => void;
}) {
  const content: ReactNode[] = [];
  let spacerHeight = 0;
  let spacerFrom = 0;
  const flush = () => {
    if (spacerHeight)
      content.push(
        <div
          key={`spacer-${spacerFrom}`}
          aria-hidden="true"
          data-source-placeholder=""
          style={{ height: spacerHeight }}
        />,
      );
    spacerHeight = 0;
  };
  for (const block of positions) {
    const lines = retained.has(block.from)
      ? store.lines(block.from)
      : undefined;
    if (!lines) {
      if (!spacerHeight) spacerFrom = block.from;
      spacerHeight += block.height;
      continue;
    }
    flush();
    content.push(
      <MeasuredBlock key={block.from} from={block.from} onMeasure={onMeasure}>
        {lines.map((line) =>
          isBlankSourceLine(line.text) ? (
            // Keep the exact bytes available to native range selection and copy.
            <pre
              key={line.line}
              aria-hidden="true"
              data-source-row={line.line}
              data-source-byte={line.start}
              data-source-line={line.line}
              className={cn(
                "overflow-hidden text-source-spacer leading-none whitespace-pre-wrap",
                display === "compact" ? "h-0" : "h-9",
              )}
            >
              {line.text}
            </pre>
          ) : (
            renderLine(line)
          ),
        )}
      </MeasuredBlock>,
    );
  }
  flush();
  return content;
}
