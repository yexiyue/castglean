import { Trans } from "@lingui/react/macro";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Show the submitted words, even after the reader has moved elsewhere. */
export function AuditionText({ text }: { text: string }) {
  return <AuditionParagraph key={text} text={text} />;
}

function AuditionParagraph({ text }: { text: string }) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = paragraph.current;
    if (!node || expanded) return;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, [expanded]);
  return (
    <div className="min-w-0 space-y-1">
      <p
        id={id}
        ref={paragraph}
        data-audition-text=""
        className={cn(
          "text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap",
          !expanded && "line-clamp-3",
        )}
      >
        {text}
      </p>
      {Array.from(text).length === 500 && (
        <p className="text-xs text-muted-foreground">
          <Trans>试听最多使用前 500 个字</Trans>
        </p>
      )}
      {(clipped || expanded) && (
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto px-0"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Trans>收起试听文本</Trans> : <Trans>展开试听文本</Trans>}
        </Button>
      )}
    </div>
  );
}
