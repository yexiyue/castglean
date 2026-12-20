import { Trans, useLingui } from "@lingui/react/macro";
import { ChapterAnalysisTask } from "@/components/assistant-ui/tools/chapter-analysis-task";
import { Button } from "@/components/ui/button";
import { CircularProgress } from "@/components/ui/progress";
import { useListeningBatch } from "@/hooks/use-listening-batch";
import type { ListeningBatch_Serialize as Batch } from "@/lib/bindings";
import { listeningStage } from "@/lib/listening-status";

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
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
      {batch.status === "running" && batch.ready < batch.total && (
        <CircularProgress
          aria-hidden
          value={batch.ready}
          max={batch.total}
          className="text-foreground"
        />
      )}
      <span role="status">
        <BatchCount batch={batch} />
        {batch.failed > 0 && ` · ${t`${batch.failed} 章失败`}`}
        {batch.status === "stopped" && ` · ${t`已停止`}`}
        {batch.status === "interrupted" && ` · ${t`已中断`}`}
      </span>
    </div>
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
  const { i18n } = useLingui();
  if (!batch)
    return failed ? (
      <Button size="xs" variant="ghost" onClick={() => void refresh()}>
        <Trans>重读章节进度</Trans>
      </Button>
    ) : null;
  const single = batch.total === 1;
  const current = single
    ? batch.chapters[0]
    : batch.status === "running"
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
  const analysisJob =
    batch.status === "running" && current?.stage === "analyzing"
      ? batch.analysisJobs[current.chapterId]
      : undefined;
  return (
    <div
      data-slot="listening-batch-card"
      data-batch-id={batch.id}
      className="flex min-w-0 flex-col items-start gap-1.5 text-sm"
    >
      {!single && <BatchSummary batch={batch} />}
      {failed && (
        <Button size="xs" variant="ghost" onClick={() => void refresh()}>
          <Trans>无法更新收听进度，点击重试</Trans>
        </Button>
      )}
      {current && (
        <>
          <div className="wrap-anywhere">
            <span className="font-medium">{current.title}</span>
            {!analysisJob && (
              <span
                className={
                  current.error ? "text-destructive" : "text-muted-foreground"
                }
              >
                {" · "}
                {listeningStage(current, batch.status, i18n)}
              </span>
            )}
          </div>
          {analysisJob && (
            <ChapterAnalysisTask
              key={analysisJob.id}
              jobId={analysisJob.id}
              status={analysisJob.status}
              chapterTitle={current.title}
            />
          )}
        </>
      )}
      {batch.settingsSaveFailed && (
        <p role="status" className="text-xs text-muted-foreground">
          <Trans>已按多角色收听，本书的默认朗读方式未能保存。</Trans>
        </p>
      )}
    </div>
  );
}
