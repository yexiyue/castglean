import { RoleSourceBlock } from "@/components/analysis/role-source-block";
import type { ByteRange, Segment, TextLine } from "@/lib/bindings";
import type { ComponentProps } from "react";
import type { ChapterPlayerSession } from "@/hooks/use-chapter-player";
import type { useSourceActions } from "./source-actions";
import { SourceLine } from "./source-line";

export function WorkspaceSourceLine({
  line,
  heading,
  projectId,
  chapterId,
  playback,
  evidence,
  analysis,
  characters,
  speakerColors,
  selection,
  showRoles,
  readableWidth,
  showLineNumbers,
  located,
  actions,
  onLineSelect,
  onSegmentSelect,
}: {
  line: TextLine;
  heading: boolean;
  projectId: string;
  chapterId: string;
  playback: Pick<ChapterPlayerSession["state"], "target" | "unit">;
  evidence: { chapterId: string; range: ByteRange } | null;
  analysis: Segment[] | null;
  characters: ComponentProps<typeof RoleSourceBlock>["characters"];
  speakerColors: ReadonlyMap<string, number>;
  selection?: { segment: Segment | null; passage?: ByteRange };
  showRoles: boolean;
  readableWidth?: boolean;
  showLineNumbers: boolean;
  located: boolean;
  actions: ReturnType<typeof useSourceActions>;
  onLineSelect: (
    line: number,
    anchor: HTMLElement | null,
    range: ByteRange,
  ) => void;
  onSegmentSelect: (segment: Segment, range: ByteRange) => void;
}) {
  // One attribution can span many paragraphs. Keep the clicked line separate
  // so editing still acts on the original segment, including its full range.
  const range = { start: line.start, end: line.end };
  const passage = selection?.passage;
  const selectedLine =
    !passage || (passage.start < line.end && line.start < passage.end);
  const highlight =
    (playback.target?.projectId === projectId &&
    playback.target.chapterId === chapterId
      ? playback.unit?.range
      : null) ??
    (evidence?.chapterId === chapterId ? evidence.range : null) ??
    (!selection?.segment && selectedLine ? passage : null);
  return (
    <SourceLine
      line={line}
      heading={heading}
      highlight={highlight}
      readableWidth={readableWidth}
      showLineNumbers={showLineNumbers}
      located={located}
      onSelect={(anchor) => onLineSelect(line.line, anchor, range)}
    >
      {analysis && (
        <RoleSourceBlock
          line={line}
          segments={analysis}
          characters={characters}
          speakerColors={speakerColors}
          selectedId={selectedLine ? (selection?.segment?.id ?? null) : null}
          hoveredId={
            actions.target?.kind === "segment" &&
            actions.target.line === line.line
              ? actions.target.segment.id
              : null
          }
          showRoles={showRoles}
          onSelect={(segment) => onSegmentSelect(segment, range)}
          onHover={(segment, anchor, number) =>
            actions.hover(segment, anchor, number, range)
          }
          onLeave={actions.leave}
          onOpen={(segment, anchor, line) => {
            actions.cancelTimer();
            actions.show({
              kind: "segment",
              segment,
              anchor,
              line,
              range,
              pinned: true,
            });
          }}
          highlight={highlight}
        />
      )}
    </SourceLine>
  );
}
