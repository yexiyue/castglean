import { useLingui } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { CircleHelpIcon } from "@/components/icons";
import type { Segment, TextLine } from "@/lib/bindings";
import { segmentPending } from "@/lib/chapter-audio";
import { cn } from "@/lib/utils";

export interface SegmentPlayback {
  playable: ReadonlySet<string>;
  playingId: string | null;
  playing: boolean;
  toggle: (segmentId: string) => void;
}
export interface SegmentSpeaker {
  id: string;
  displayName: string;
}

export function speakerLabel(
  segment: Segment,
  characters: readonly SegmentSpeaker[],
  labels: {
    narrator: string;
    unknown: string;
    ambiguous: string;
    unassigned: string;
    chorus: string;
    anonymous: string;
  },
) {
  const attribution = segment.attribution;
  switch (attribution.state) {
    case "group":
      return `${attribution.group.name} · ${labels[attribution.mode]}`;
    case "narrator":
      return labels.narrator;
    case "ambiguous":
      return labels.ambiguous;
    case "unassigned":
      return labels.unassigned;
    case "unknown":
      return labels.unknown;
    case "resolved":
      return (
        characters.find(({ id }) => id === attribution.character_id)
          ?.displayName ?? labels.unknown
      );
  }
}

type Range = { start: number; end: number };

export function segmentSpeakerColor(
  segment: Segment | null | undefined,
  speakerColors: ReadonlyMap<string, number>,
): number | undefined {
  const attribution = segment?.attribution;
  return attribution?.state === "resolved"
    ? speakerColors.get(attribution.character_id)
    : undefined;
}

type Props = {
  line: TextLine;
  segments: Segment[];
  characters: SegmentSpeaker[];
  speakerColors: ReadonlyMap<string, number>;
  showRoles: boolean;
  compact?: boolean;
  selectedId: string | null;
  hoveredId: string | null;
  highlight?: Range | null;
  onHover: (segment: Segment, anchor: HTMLElement, line: number) => void;
  onLeave: () => void;
  onOpen: (segment: Segment, anchor: HTMLElement, line: number) => void;
  onSelect: (segment: Segment) => void;
};

/** Inline source leaves keep line layout and original byte coordinates. */
export function RoleSourceBlock({
  line,
  segments,
  characters,
  speakerColors,
  showRoles,
  compact = false,
  selectedId,
  hoveredId,
  highlight,
  onHover,
  onLeave,
  onOpen,
  onSelect,
}: Props) {
  const { t } = useLingui();
  const encoder = new TextEncoder();
  const bytes = encoder.encode(line.text);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const indentLength = line.text.length - line.text.trimStart().length;
  const firstVisibleByte =
    line.start + encoder.encode(line.text.slice(0, indentLength)).length;
  const slice = (from: number, to: number) =>
    decoder.decode(bytes.subarray(from - line.start, to - line.start));
  const fragments: (Range & { segment?: Segment })[] = [];
  let cursor = line.start;
  for (const segment of segments) {
    if (segment.range.end <= line.start) continue;
    if (segment.range.start >= line.end) break;
    const start = Math.max(cursor, segment.range.start);
    const end = Math.min(segment.range.end, line.end);
    if (start >= end) continue;
    if (cursor < start) fragments.push({ start: cursor, end: start });
    fragments.push({ start, end, segment });
    cursor = end;
  }
  if (cursor < line.end) fragments.push({ start: cursor, end: line.end });
  const leadingSegment = fragments.find(
    ({ end }) => end > firstVisibleByte,
  )?.segment;
  const collapseIndent =
    compact &&
    showRoles &&
    indentLength > 0 &&
    leadingSegment?.kind !== "unassigned" &&
    leadingSegment?.attribution.state === "resolved";
  const body: ReactNode[] = [];
  for (const { start, end, segment } of fragments) {
    const name =
      segment &&
      speakerLabel(segment, characters, {
        narrator: t`旁白`,
        unknown: t`未知`,
        ambiguous: t`歧义`,
        unassigned: t`未标注`,
        chorus: t`齐声`,
        anonymous: t`匿名发言`,
      });
    const pending = !!segment && segmentPending(segment);
    const group = showRoles && segment?.attribution.state === "group";
    const speakerColor = showRoles
      ? segmentSpeakerColor(segment, speakerColors)
      : undefined;
    const text = slice(start, end);
    const trimmedText = text.trimStart();
    const interactive =
      !!segment && segment.kind !== "unassigned" && !!trimmedText;
    const visibleText = interactive ? trimmedText : text;
    const indent = text.slice(0, text.length - visibleText.length);
    const visibleStart = start + (indent ? encoder.encode(indent).length : 0);
    const from = Math.max(visibleStart, highlight?.start ?? end);
    const to = Math.min(end, highlight?.end ?? start);
    const content =
      from < to ? (
        <>
          {slice(visibleStart, from)}
          <mark className="bg-primary/15 text-inherit">{slice(from, to)}</mark>
          {slice(to, end)}
        </>
      ) : (
        visibleText
      );
    if (!interactive) {
      body.push(
        <span
          key={start}
          className={
            collapseIndent && end <= firstVisibleByte
              ? "text-source-spacer"
              : undefined
          }
        >
          {content}
        </span>,
      );
      continue;
    }
    // Keep indentation selectable at its original position, outside the interactive fill.
    if (indent) {
      body.push(
        <span
          key={`indent-${start}`}
          className={
            collapseIndent && visibleStart === firstVisibleByte
              ? "text-source-spacer"
              : undefined
          }
        >
          {indent}
        </span>,
      );
    }
    body.push(
      // biome-ignore lint/a11y/useSemanticElements: The original range must retain native text selection and line wrapping.
      <span
        key={start}
        data-segment-id={segment.id}
        data-selected={selectedId === segment.id}
        data-hovered={hoveredId === segment.id}
        data-source-byte={start}
        role="button"
        aria-haspopup="dialog"
        aria-description={pending ? `${t`归属待确认`} · ${name}` : name}
        tabIndex={0}
        data-speaker-color={speakerColor}
        className={cn(
          "rounded-sm box-decoration-clone focus-visible:outline focus-visible:outline-ring",
          speakerColor !== undefined
            ? "source-speaker speaker-color"
            : "source-neutral-segment",
        )}
        onPointerEnter={(event) =>
          onHover(segment, event.currentTarget, line.line)
        }
        onPointerLeave={onLeave}
        onFocus={(event) => {
          if (event.target === event.currentTarget)
            onHover(segment, event.currentTarget, line.line);
        }}
        onBlur={onLeave}
        onClick={() => {
          if (window.getSelection()?.isCollapsed) onSelect(segment);
        }}
        onKeyDown={(event) => {
          if (
            event.currentTarget !== event.target ||
            ![" ", "Enter"].includes(event.key)
          )
            return;
          event.preventDefault();
          onOpen(segment, event.currentTarget, line.line);
        }}
      >
        {showRoles && (pending || group) && start === segment.range.start && (
          <span
            data-slot="speaker-inline"
            aria-hidden="true"
            className="select-none"
          >
            <span className="me-0.5 inline-flex max-w-28 items-center gap-1 ps-1 align-middle text-xs leading-4 font-medium">
              {pending && (
                <CircleHelpIcon className="size-3 shrink-0 text-destructive" />
              )}
              <span className="truncate">{name}</span>
            </span>
            {"\u2060"}
          </span>
        )}
        {content}
      </span>,
    );
  }
  return body;
}
