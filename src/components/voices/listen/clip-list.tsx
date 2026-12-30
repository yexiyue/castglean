import { Trans, useLingui } from "@lingui/react/macro";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef } from "react";
import { PlainButton } from "@/components/ui/button";
import type { ListenClip } from "../listen-batch";
import type { Clip } from "./session";
import { ClipStatus } from "./status";

export function ListenClipList({
  clips,
  active,
  onSelect,
  disabled,
  selection,
}: {
  clips: (Clip | ListenClip)[];
  active: string;
  onSelect: (id: string) => void;
  disabled: boolean;
  selection?: (index: number, title: string) => ReactNode;
}) {
  const { t } = useLingui();
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const container = list.current;
    const row = container?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!container || !row || !active) return;
    const top = row.offsetTop;
    const end = top + row.offsetHeight - container.clientHeight;
    container.scrollTop = Math.min(top, Math.max(end, container.scrollTop));
  }, [active]);
  return (
    <ol
      ref={list}
      className={cn(
        "relative grid min-w-0 gap-0.5 overflow-y-auto p-1",
        selection ? "max-h-44" : "max-h-28",
      )}
      aria-label={t`本次录音`}
    >
      {clips.map((item, i) => (
        <li
          key={item.id}
          className={cn("flex min-w-0 items-center", selection && "gap-3 pl-2")}
        >
          {selection?.(i, t`第 ${i + 1} 段`)}
          <PlainButton
            type="button"
            className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded-md px-2 text-xs hover:bg-muted aria-pressed:bg-accent"
            aria-pressed={item.id === active}
            disabled={disabled}
            onClick={() => onSelect(item.id)}
          >
            <span>
              <Trans>第 {i + 1} 段</Trans>
            </span>
            <span className="text-muted-foreground tabular-nums">
              {item.selected.duration?.toFixed(1)} s
            </span>
            <span className="flex-1 truncate text-left text-muted-foreground">
              {item.transcript ||
                (item.source_kind === "file" ? item.original.file_name : "")}
            </span>
            <span className="ml-auto">
              <ClipStatus clip={item} />
            </span>
          </PlainButton>
        </li>
      ))}
    </ol>
  );
}
