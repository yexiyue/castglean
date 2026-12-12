import { useLingui } from "@lingui/react/macro";
import { useContext } from "react";
import { DomainToolContext } from "@/components/assistant-ui/tools/domain-tool-context";
import { ChapterAudioResult } from "@/components/assistant-ui/tools/result-surfaces/chapter-audio-result";
import { BatchResult } from "@/components/listening/batch-progress";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ResultReference } from "@/lib/bindings";

export function TaskArtifacts({
  results,
  chapterId,
}: {
  results?: ResultReference[];
  chapterId?: string | null;
}) {
  const domain = useContext(DomainToolContext);
  const { t } = useLingui();
  if (!domain || !results?.length) return null;
  const labels: Record<string, string> = {
    chapter_analysis: t`查看章节分析`,
    chapter_split_proposal: t`查看分章方案`,
    casting_suggestion: t`查看选角建议`,
    listening_batch: t`查看朗读批次`,
    chapter_audio: t`查看章节音频`,
  };
  return (
    <div className="flex flex-wrap gap-1">
      {results.map((ref) => {
        const key = JSON.stringify([ref.kind, ref.id]);
        const label = labels[ref.kind];
        if (
          ref.kind === "listening_batch" ||
          (ref.kind === "chapter_audio" && chapterId)
        ) {
          return (
            <Popover key={key}>
              <PopoverTrigger render={<Button variant="outline" size="xs" />}>
                {label}
              </PopoverTrigger>
              <PopoverContent>
                <PopoverTitle>{label}</PopoverTitle>
                {ref.kind === "listening_batch" ? (
                  <BatchResult projectId={domain.projectId} batchId={ref.id} />
                ) : (
                  chapterId && (
                    <ChapterAudioResult
                      projectId={domain.projectId}
                      chapterId={chapterId}
                      runId={ref.id}
                    />
                  )
                )}
              </PopoverContent>
            </Popover>
          );
        }
        if (
          !domain.onReview ||
          ![
            "chapter_analysis",
            "chapter_split_proposal",
            "casting_suggestion",
          ].includes(ref.kind)
        )
          return (
            <span key={key} className="text-xs text-muted-foreground">
              {ref.summary}
            </span>
          );
        return (
          <Button
            key={key}
            variant="outline"
            size="xs"
            title={ref.summary}
            onClick={(event) => domain.onReview?.(ref, event.currentTarget)}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
}
