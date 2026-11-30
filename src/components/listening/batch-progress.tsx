import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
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

export function BatchSummary({ batch }: { batch: Batch }) {
  const { t } = useLingui();
  return (
    <span role="status" className="text-xs text-muted-foreground tabular-nums">
      <Trans>
        已就绪 {batch.ready}/{batch.total} 章
      </Trans>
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
    batch.status === "running" &&
    batch.chapters.find((c) =>
      ["checking", "analyzing", "casting", "generating"].includes(c.stage),
    );
  return (
    <div className="grid gap-1">
      <BatchSummary batch={batch} />
      {current && (
        <span className="text-xs">
          {current.title} · {stageLabel(current, batch.status)}
        </span>
      )}
    </div>
  );
}
