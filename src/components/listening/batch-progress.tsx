import { Trans, useLingui } from "@lingui/react/macro";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import type {
  ListeningBatch_Serialize as Batch,
  BatchChapter_Serialize,
} from "@/lib/bindings";

export function useChapterStageLabel() {
  const { t } = useLingui();
  const stages = {
    queued: t`待生成`,
    checking: t`正在检查`,
    analyzing: t`正在分析角色`,
    casting: t`正在分配音色`,
    waiting_for_audio: t`等待生成音频`,
    generating: t`正在生成音频`,
    reused: t`沿用已有音频`,
    completed: t`已生成`,
    failed: t`失败`,
  };
  return (chapter: BatchChapter_Serialize, status: Batch["status"]) => {
    if (chapter.error === "analysis_model_required") return t`请选择分析模型`;
    if (chapter.error === "voice_required") return t`请准备旁白音色`;
    if (
      status !== "running" &&
      !["failed", "completed", "reused"].includes(chapter.stage)
    )
      return t`待继续`;
    return stages[chapter.stage];
  };
}

/** 批次就绪章数。播放栏左区与播放列表浮层共用同一句，浮层打开时左区不再重复显示。 */
export function BatchCount({ batch }: { batch: Batch }) {
  return (
    <Trans>
      已就绪 {batch.ready}/{batch.total} 章
    </Trans>
  );
}

export function BatchSummary({ batch }: { batch: Batch }) {
  const { t } = useLingui();
  return (
    <span role="status" className="text-xs text-muted-foreground tabular-nums">
      <BatchCount batch={batch} />
      {batch.failed > 0 && ` · ${t`${batch.failed} 章失败`}`}
      {batch.status === "stopped" && ` · ${t`已停止`}`}
      {batch.status === "interrupted" && ` · ${t`已中断`}`}
    </span>
  );
}

export function BatchResult({
  projectId,
  batchId,
}: {
  projectId: string;
  batchId: string;
}) {
  const { batch, failed, refresh } = useListeningBatch(projectId, batchId);
  const stageLabel = useChapterStageLabel();
  if (!batch)
    return failed ? (
      <Button size="xs" variant="ghost" onClick={() => void refresh()}>
        <Trans>重读章节进度</Trans>
      </Button>
    ) : null;
  const current =
    batch.status === "running"
      ? batch.chapters.find((c) =>
          [
            "checking",
            "analyzing",
            "casting",
            "waiting_for_audio",
            "generating",
          ].includes(c.stage),
        )
      : undefined;
  const analysisRun =
    current?.stage === "analyzing"
      ? batch.analysisRuns[current.chapterId]
      : undefined;
  return (
    <Card
      data-slot="listening-batch-card"
      data-batch-id={batch.id}
      size="sm"
      variant="muted"
    >
      <CardContent className="grid gap-1">
        <BatchSummary batch={batch} />
        {current && (
          <>
            <div className="text-xs wrap-break-word">
              {current.title}
              {!analysisRun && ` · ${stageLabel(current, batch.status)}`}
            </div>
            {analysisRun && (
              <ChapterAnalysisTask
                key={analysisRun.id}
                runId={analysisRun.id}
                runStatus={analysisRun.status}
                chapterTitle={current.title}
                poll
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
